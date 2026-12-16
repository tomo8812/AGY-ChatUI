export const answerFeedbackReasons = [
  'visual', 'incorrect', 'mismatch', 'performance', 'tone', 'safety', 'other',
] as const;
export type AnswerFeedbackReason = typeof answerFeedbackReasons[number];
export type AnswerFeedbackRating = 'up' | 'down';
export const MAX_ANSWER_FEEDBACK_GRAPHEMES = 2000;
// Also bound resource use for pathological sequences within one grapheme.
export const MAX_ANSWER_FEEDBACK_CODE_UNITS = 8192;

let segmenter: Intl.Segmenter | undefined;

export function countFeedbackGraphemes(value: string): number {
  if (typeof Intl.Segmenter === 'function') {
    segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    let count = 0;
    for (const _ of segmenter.segment(value)) count++;
    return count;
  }
  return Array.from(value).length;
}

export type AnswerFeedbackInput =
  | { rating: 'up' | null }
  | { rating: 'down'; reason?: AnswerFeedbackReason; details?: string };

export interface AnswerFeedbackStatus {
  messageId: string;
  rating: AnswerFeedbackRating;
}
export interface AnswerFeedbackList {
  feedback: AnswerFeedbackStatus[];
}
export interface AnswerFeedbackSave {
  messageId: string;
  rating: AnswerFeedbackRating | null;
}
