import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../db/database.js';
import { isArtifactError } from '../artifacts/errors.js';
import { requireAuth } from '../routes/auth-routes.js';
import type { TaskWakes } from './task-wakes.js';

const schema = z.object({
  clientTaskId:z.string().uuid(), chatId:z.string().min(1).max(128),
  executeAt:z.number().int().safe(),
  text:z.string().max(100_000).refine((s)=>s.trim().length>0),
}).strict(); // no attachments, credentials, third-party triggers, or implicit recurrence

function requireTaskSession(req: FastifyRequest, reply: FastifyReply, db: AppDatabase) {
  const session = requireAuth(req, reply, db);
  if (!session) return;
  // In the UI, the displayed owner and the request's browser cookies can
  // diverge after another tab signs in. The header is a consistency check,
  // never authentication: clients with only a cookie act as that session.
  const expected = req.headers['x-agy-expected-owner'];
  if (expected !== undefined && expected !== session.user.id) {
    reply.code(409).send({error:'TASK_OWNER_CHANGED',message:'ログイン中のアカウントが変わりました。ページを再読み込みしてください。'});
    return;
  }
  return session;
}

export function registerTaskWakeRoutes(app: FastifyInstance, db: AppDatabase, tasks: TaskWakes): void {
  app.get('/api/task-wakes',async(req,reply)=>{
    const session=requireTaskSession(req,reply,db);
    if (!session) return;
    reply.header('Cache-Control','no-store');
    return {tasks:tasks.list(session.user.id)};
  });
  app.post('/api/task-wakes',async(req,reply)=>{
    const session=requireTaskSession(req,reply,db);
    if (!session) return;
    const body=schema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({error:'INVALID_INPUT',message:'チャット、予約時刻、本文を確認してください。'});
    try {
      const {task,created}=tasks.create(session.user.id,body.data);
      return reply.code(created?201:200).send({task});
    } catch(err) {
      if(isArtifactError(err)) return reply.code(err.statusCode).send({error:err.code,message:err.message});
      throw err;
    }
  });
  app.post('/api/task-wakes/:id/cancel',async(req,reply)=>{
    const session=requireTaskSession(req,reply,db);
    if (!session) return;
    try {
      return {task:tasks.cancel(session.user.id,(req.params as {id:string}).id)};
    } catch(err) {
      if(isArtifactError(err)) return reply.code(err.statusCode).send({error:err.code,message:err.message});
      throw err;
    }
  });
}
