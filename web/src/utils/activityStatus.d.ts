import type {MessageRecord, ToolCallItem} from '../types';
import type {getMessageActivity} from './messageActivity';
type Status = MessageRecord['status'];
export function splitToolInput(input: unknown): {summary?: string; args: unknown};
export function toolIsActive(tool: ToolCallItem): boolean;
export function currentActivity(blocks: ReturnType<typeof getMessageActivity>['blocks'], status: Status, hasAnswer: boolean): string | undefined;
export function historyLabel(message: MessageRecord): string;
