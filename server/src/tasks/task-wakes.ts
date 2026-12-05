import crypto from 'node:crypto';
import { ArtifactError, isArtifactError } from '../artifacts/errors.js';
import { prepareTurn, requireTurnTarget, type TurnEnvironment } from './turn-preflight.js';

type State = 'pending' | 'admitted' | 'cancelled' | 'expired' | 'needs_attention';
export interface TaskWake {
  id: string; chatId: string; text: string; executeAt: number; createdAt: number;
  status: State; runId: string | null; runStatus: string | null; errorMessage: string | null;
}
export interface CreateTaskWake { clientTaskId: string; chatId: string; executeAt: number; text: string }
interface Due { user_id: string; id: string; chat_id: string; project_id: string | null; prompt_text: string; dispatch_id: string; execute_at: number; auth_generation: number }
export const WAKE_GRACE_MS = 15 * 60_000;
const MAX_ADVANCE = 365 * 24 * 60 * 60_000;
const EXPIRED = '予約時刻から15分を過ぎたため送信していません。必要なら新しい時刻で予約してください。';
const TARGET_CHANGED = '予約時とチャットの所属先が異なります。現在のチャットを確認して予約し直してください。';
const AUTH_CHANGED = '予約後にAntigravityの認証が変更されたため送信していません。使用するアカウントを確認して予約し直してください。';
const UNKNOWN = '予約を受付できませんでした。チャットの状態を確認し、必要なら予約し直してください。';
const viewSql = `SELECT t.id,t.chat_id AS chatId,t.prompt_text AS text,t.execute_at AS executeAt,
 t.created_at AS createdAt,t.status,t.run_id AS runId,r.status AS runStatus,
 COALESCE(t.error_message,CASE WHEN r.stop_reason='server_restart' THEN 'サーバー再起動で実行が中断されました。再送する前にチャットで結果を確認してください。'
 WHEN r.status='error' THEN '実行中にエラーが発生しました。チャットで結果を確認してください。' END) AS errorMessage FROM task_wakes t
 LEFT JOIN runs r ON r.id=t.run_id AND r.user_id=t.user_id AND r.chat_id=t.chat_id`;

export class TaskWakes {
  private timer?: ReturnType<typeof setTimeout>;
  private enabled = false;
  private lifetime = new AbortController();
  private readonly working = new Map<string, Promise<void>>(); // At most one preparation per owner.
  private get sql() { return this.env.db.db; }

  constructor(private readonly env: TurnEnvironment, private readonly now = Date.now,
    private readonly prepare: typeof prepareTurn = prepareTurn) {}

  get(userId: string, id: string): TaskWake | undefined {
    return this.sql.prepare(viewSql+' WHERE t.user_id=? AND t.id=?').get(userId,id) as unknown as TaskWake | undefined;
  }
  list(userId: string): TaskWake[] {
    // Keep every outstanding reservation and the newest 100 terminal receipts.
    return this.sql.prepare(viewSql+` WHERE t.user_id=? AND (t.status='pending' OR (t.status='admitted' AND r.finished_at IS NULL AND r.id IS NOT NULL) OR t.id IN (
      SELECT h.id FROM task_wakes h LEFT JOIN runs hr ON hr.id=h.run_id
      WHERE h.user_id=? AND h.status!='pending' AND NOT (h.status='admitted' AND hr.finished_at IS NULL AND hr.id IS NOT NULL)
      ORDER BY COALESCE(hr.finished_at,h.created_at) DESC,h.id LIMIT 100
    )) ORDER BY t.created_at DESC,t.id`).all(userId,userId) as unknown as TaskWake[];
  }
  create(userId: string, spec: CreateTaskWake): { task: TaskWake; created: boolean } {
    this.sql.exec('BEGIN IMMEDIATE');
    let created = false;
    try {
      const prior = this.get(userId,spec.clientTaskId);
      if (prior) {
        if (prior.chatId!==spec.chatId || prior.executeAt!==spec.executeAt || prior.text!==spec.text) {
          throw new ArtifactError('TASK_ID_CONFLICT','同じ予約IDの内容が異なります。予約一覧を確認してください。',409);
        }
      } else {
        const chat = requireTurnTarget(this.env,userId,spec.chatId);
        // All local AGY authentication mutations advance updatedAt monotonically, including
        // disconnect/rebind to a similarly-labelled account. Never copy account labels or secrets.
        const authGeneration=this.env.db.getAgyProfile(userId)!.updatedAt;
        const now=this.now();
        if (!Number.isSafeInteger(spec.executeAt) || spec.executeAt<=now || spec.executeAt-now>MAX_ADVANCE) {
          throw new ArtifactError('INVALID_TIME','現在より後、365日以内の時刻を選んでください。',400);
        }
        const count = this.sql.prepare("SELECT COUNT(*) AS n FROM task_wakes WHERE user_id=? AND status='pending'").get(userId);
        if (Number(count?.n)>=100) throw new ArtifactError('TOO_MANY_TASKS','待機中の予約は100件までです。不要な予約を取り消してください。',409);
        this.sql.prepare(`INSERT INTO task_wakes (user_id,id,chat_id,project_id,prompt_text,execute_at,created_at,status,dispatch_id,auth_generation)
          VALUES (?,?,?,?,?,?,?,'pending',?,?)`).run(userId,spec.clientTaskId,chat.id,chat.projectId,spec.text,spec.executeAt,now,'task:'+crypto.randomUUID(),authGeneration);
        created=true;
      }
      this.sql.exec('COMMIT');
    } catch(err) { this.sql.exec('ROLLBACK'); throw err; }
    if (created) this.arm();
    return { task:this.get(userId,spec.clientTaskId)!, created };
  }
  cancel(userId: string, id: string): TaskWake {
    // Never translate cancellation of a future delivery into cancellation of a native run.
    this.sql.prepare("UPDATE task_wakes SET status='cancelled' WHERE user_id=? AND id=? AND status='pending'").run(userId,id);
    const task=this.get(userId,id);
    if (!task) throw new ArtifactError('NOT_FOUND','予約が見つかりません。',404);
    if (task.status!=='cancelled') throw new ArtifactError('TASK_NOT_PENDING','すでに待機中ではありません。現在の状態を確認してください。',409);
    this.arm();
    return task;
  }
  start(): void { if(this.lifetime.signal.aborted) this.lifetime=new AbortController(); this.enabled=true; this.arm(); }
  stop(): void { this.enabled=false; clearTimeout(this.timer); this.lifetime.abort(); }
  async drain(): Promise<void> { await Promise.allSettled(this.working.values()); }

  private candidate(): Due | undefined {
    if (this.working.size>=4) return;
    const excluded=Array.from(this.working.keys());
    const filter=excluded.length?' AND user_id NOT IN ('+excluded.map(()=>'?').join(',')+')':'';
    return this.sql.prepare("SELECT user_id,id,chat_id,project_id,prompt_text,dispatch_id,execute_at,auth_generation FROM task_wakes WHERE status='pending'"+
      filter+" ORDER BY execute_at,created_at LIMIT 1").get(...excluded) as unknown as Due | undefined;
  }
  private arm(): void {
    clearTimeout(this.timer);
    if (!this.enabled) return;
    const next=this.candidate();
    if (!next) return;
    this.timer=setTimeout(()=>this.pump(),Math.max(0, Math.min(2_147_000_000,next.execute_at-this.now())));
    this.timer.unref();
  }
  private pump(): void {
    if (!this.enabled) return;
    this.sql.prepare("UPDATE task_wakes SET status='expired',error_message=? WHERE status='pending' AND execute_at<?")
      .run(EXPIRED,this.now()-WAKE_GRACE_MS);
    let next: Due | undefined;
    while ((next=this.candidate()) && next.execute_at<=this.now()) {
      const item=next;
      // Register before doing work; no idle polling and no ACP calls for expired rows.
      this.working.set(item.user_id,Promise.resolve().then(()=>this.deliver(item)).finally(()=>{
        this.working.delete(item.user_id);
        this.arm();
      }));
    }
    this.arm();
  }
  private mark(d: Due,status: State,message: string): void {
    this.sql.prepare("UPDATE task_wakes SET status=?,error_message=? WHERE user_id=? AND id=? AND status='pending'")
      .run(status,message,d.user_id,d.id);
  }
  private canDeliver(d: Due): boolean {
    if (!this.enabled || this.get(d.user_id,d.id)?.status!=='pending') return false;
    if (this.now()<d.execute_at) return false; // wall clock moved back during restoration
    if (this.now()>d.execute_at+WAKE_GRACE_MS) { this.mark(d,'expired',EXPIRED); return false; }
    const changed=this.scopeError(d);
    if (changed) { this.mark(d,'needs_attention',changed); return false; }
    return true;
  }
  private scopeError(d: Due): string | null {
    const profile=this.env.db.getAgyProfile(d.user_id);
    if (profile?.authStatus!=='authenticated' || profile.updatedAt!==d.auth_generation) return AUTH_CHANGED;
    const chat=this.env.db.getChat(d.user_id,d.chat_id);
    return !chat || chat.projectId!==d.project_id ? TARGET_CHANGED : null;
  }
  private async deliver(d: Due): Promise<void> {
    try {
      if (!this.canDeliver(d)) return;
      await this.prepare(this.env,d.user_id,d.chat_id,this.lifetime.signal);
      if (!this.canDeliver(d)) return;
      const delivered=this.env.scheduler.enqueueTurn({
        userId:d.user_id, chatId:d.chat_id, userText:d.prompt_text, attachments:[], clientMessageId:d.dispatch_id,
        assertDispatchAllowed:()=>{
          if (!this.enabled) throw new ArtifactError('TASK_SCOPE_CHANGED','サーバー停止中のため送信していません。チャットで結果を確認してください。',503);
          const now=this.now(), expired=now>d.execute_at+WAKE_GRACE_MS;
          const changed=expired ? EXPIRED : now<d.execute_at
            ? 'サーバー時刻が予約時刻より前に戻ったため送信していません。時刻を確認して予約し直してください。'
            : this.scopeError(d);
          if (!changed) return;
          this.sql.prepare("UPDATE task_wakes SET status=?,error_message=? WHERE user_id=? AND id=? AND status='admitted'")
            .run(expired?'expired':'needs_attention',changed,d.user_id,d.id);
          throw new ArtifactError('TASK_SCOPE_CHANGED',changed,409);
        },
        persistWithMessage:(_messageId,runId)=>{
          // This guarded UPDATE is inside the same BEGIN IMMEDIATE as the message, run and sync event.
          // Throwing aborts all four if a separate connection won cancellation, admission or expiry.
          const now=this.now();
          const ready=this.sql.prepare(`UPDATE task_wakes SET status='admitted',run_id=?
            WHERE user_id=? AND id=? AND status='pending' AND execute_at BETWEEN ? AND ?
            AND EXISTS(SELECT 1 FROM agy_profiles p WHERE p.user_id=task_wakes.user_id AND p.auth_status='authenticated' AND p.updated_at=task_wakes.auth_generation)
            AND EXISTS(SELECT 1 FROM chats c WHERE c.id=task_wakes.chat_id AND c.user_id=task_wakes.user_id AND c.project_id IS task_wakes.project_id)`)
            .run(runId,d.user_id,d.id,now-WAKE_GRACE_MS,now);
          if (!ready.changes) throw new Error('Wake changed before admission');
          return undefined;
        },
      });
      if (delivered.deduplicated) {
        // A genuine previous delivery already has its atomic receipt. Never adopt an unrelated old run.
        this.mark(d,'needs_attention',UNKNOWN);
      }
    } catch(err) {
      if (!this.canDeliver(d)) return;
      // Never copy a native diagnostic, path, session id or prompt into the task list.
      const reason = isArtifactError(err) && err.code==='SESSION_RESTORE_FAILED'
        ? '既存のセッションを復元できません。チャットの復元状態を確認して予約し直してください。'
        : isArtifactError(err) && ['WORKSPACE_RECOVERY_REQUIRED','PROJECT_CONTEXT_REFRESH_BUSY','AGY_AUTH_REQUIRED','CHAT_DELETING'].includes(err.code)
          ? err.message : isArtifactError(err) && ['BUILTIN_MCP_STARTUP_FAILED','BUILTIN_SKILLS_UNAVAILABLE','BUILTIN_RULES_UNAVAILABLE','ACP_STARTUP_UNAVAILABLE'].includes(err.code)
            ? 'Antigravityの必須機能を準備できません。チャットで復旧手順を確認して予約し直してください。' : UNKNOWN;
      this.mark(d,'needs_attention',reason);
    }
  }
}
