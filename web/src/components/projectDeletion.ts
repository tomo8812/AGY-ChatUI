import { api } from '../api/client';
import type { ProjectRecord } from '../types';

/** The settings form and mobile action sheet must show the same consequences. */
export async function deleteProjectWithConfirmation(project: ProjectRecord, onConfirmed: () => void) {
  if (!window.confirm(`プロジェクト "${project.name}" を削除しますか？（所属チャット自体は通常のチャットとして残ります）`)) return false;
  onConfirmed();
  await api.deleteProject(project.id);
  return true;
}
