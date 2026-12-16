import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  answerFeedbackReasons, countFeedbackGraphemes, MAX_ANSWER_FEEDBACK_CODE_UNITS,
  MAX_ANSWER_FEEDBACK_GRAPHEMES, type AnswerFeedbackList, type AnswerFeedbackSave,
} from '../../../shared/answer-feedback.js';
import { requireAuth, type RouteDeps } from './auth-routes.js';

const inputSchema = z.union([
  z.object({ rating: z.literal('up') }).strict(),
  z.object({ rating: z.null() }).strict(),
  z.object({
    rating: z.literal('down'),
    reason: z.enum(answerFeedbackReasons).optional(),
    details: z.string().max(MAX_ANSWER_FEEDBACK_CODE_UNITS)
      .refine(s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s) &&
        countFeedbackGraphemes(s) <= MAX_ANSWER_FEEDBACK_GRAPHEMES)
      .optional(),
  }).strict(),
]);

/** Private, owner-only UI state. No AGY calls, transcript mutation, or sync events. */
export function registerAnswerFeedbackRoutes(app: FastifyInstance, { db }: RouteDeps) {
  app.get('/api/chats/:chatId/answer-feedback', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie');
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    if (!db.getChat(session.user.id, chatId)) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    }
    return { feedback: db.listAnswerFeedback(session.user.id, chatId) } satisfies AnswerFeedbackList;
  });

  app.put('/api/chats/:chatId/messages/:messageId/feedback', { bodyLimit: 52 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie');
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const input = inputSchema.safeParse(req.body);
    if (!input.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '理由を確認してください。詳しい内容は2,000文字までです。' });
    }
    const { chatId, messageId } = req.params as { chatId: string; messageId: string };
    const saved = db.setAnswerFeedback(session.user.id, chatId, messageId, input.data);
    if (!saved) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '評価できる回答が見つかりません。' });
    }
    return saved satisfies AnswerFeedbackSave;
  });
}
