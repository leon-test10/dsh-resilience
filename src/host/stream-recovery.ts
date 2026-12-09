import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
import type { SessionEvent, SessionSeq, SurfaceIntent } from '@deepseek-ai/dsh-session/types';
import { LOOP_DETECTION_DEFAULTS } from '../shared/loop-detection.ts';
import { ReasoningLoopBreaker } from '../vendor/loop-detector.ts';

export const STREAM_NOTICE_SOURCE = 'plugin:dsh-resilience-guard';

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'plugin:dsh-resilience-guard': { kind: typeof STREAM_NOTICE_SOURCE; form: 'notice'; summary: string };
  }
}

export type StreamRecoveryStop = 'limit' | 'tool' | 'paused' | 'no-output';

export interface StreamRecovery {
  turn: number;
  epoch: number;
  attempts: number;
  awaitingStep: boolean;
  progressed: boolean;
  pending?: { channel: 'reasoning' | 'text'; message?: SessionEvent<'assistant/message'> };
  stopped?: StreamRecoveryStop;
}

export const STREAM_RECOVERY_COPY = {
  zh: {
    omitted: '已从模型上下文省略一段未产生结果的重复推理。',
    omittedTitle: '已省略重复推理',
    progress: '继续原任务，从已确认的结果出发，完成一个可以验证的下一步。如果已有结果足够，请直接交付。请复用已完成的工具结果。',
    progressTitle: '会话恢复：推进下一步',
    deliver: '根据原任务和已确认的结果，先交付现在能用的成果。若只能部分完成，请给出已完成的部分和继续所需的具体信息。请避免重复已完成的操作。',
    deliverTitle: '会话恢复：交付已有成果',
    stoppedTitle: '会话恢复已暂停',
    limit: '模型再次陷入复读。已保留正文和已确认的工具结果，可从当前进度继续。',
    tool: '有工具执行结果尚未确认。请核验其状态后从当前进度继续。',
    paused: '已截断重复输出并保留已有进度。当前会话等待手动继续。',
    'no-output': '恢复后未获得新的正文或已确认的工具结果。已保留当前进度。',
  },
  en: {
    omitted: 'Repetitive reasoning from a step with no usable output was omitted from model context.',
    omittedTitle: 'Repetitive reasoning omitted',
    progress: 'Continue the original task from the confirmed results. Take one concrete, verifiable step, or deliver the result now if the evidence is sufficient. Reuse completed tool results.',
    progressTitle: 'Session Recovery: take the next step',
    deliver: 'Use the original task and the confirmed evidence to give a usable result now. If blocked, report the completed portion and exactly what is still needed. Avoid repeating completed operations.',
    deliverTitle: 'Session Recovery: deliver available results',
    stoppedTitle: 'Session Recovery paused',
    limit: 'The model started repeating again. Existing output and confirmed tool results are available for a manual continuation.',
    tool: 'A tool outcome is still unconfirmed. Check its state before continuing from the current progress.',
    paused: 'Repetitive output was cut and existing progress was kept. The conversation is waiting for you.',
    'no-output': 'Recovery produced no new reply or confirmed tool result. Existing progress was kept.',
  },
  ru: {
    omitted: 'Повторяющиеся рассуждения шага без результата исключены из контекста модели.',
    omittedTitle: 'Повторяющиеся рассуждения исключены',
    progress: 'Продолжите исходную задачу с подтверждённых результатов. Выполните один проверяемый шаг или сразу выдайте результат, если данных достаточно. Используйте уже полученные результаты инструментов.',
    progressTitle: 'Восстановление: следующий шаг',
    deliver: 'Предоставьте доступную часть результата по исходной задаче. Укажите, что уже сделано и каких данных не хватает. Используйте результаты завершённых действий.',
    deliverTitle: 'Восстановление: доступный результат',
    stoppedTitle: 'Восстановление приостановлено',
    limit: 'Модель снова начала повторяться. Ответы и подтверждённые результаты инструментов сохранены для ручного продолжения.',
    tool: 'Результат одного из инструментов ещё неизвестен. Проверьте его перед продолжением.',
    paused: 'Повторяющийся вывод прерван. Прогресс сохранён, сессия ждёт ручного продолжения.',
    'no-output': 'Восстановление не дало нового ответа или подтверждённого результата. Текущий прогресс сохранён.',
  },
  ja: {
    omitted: '結果が得られなかったステップの反復推論をモデルのコンテキストから除外しました。',
    omittedTitle: '反復推論を除外しました',
    progress: '確認済みの結果から元のタスクを続け、検証できる次の一手を実行してください。情報が十分なら成果を提示し、完了したツールの結果を再利用してください。',
    progressTitle: 'セッション復旧：次の一手',
    deliver: '元の依頼と確認済みの結果を使って、今すぐ利用できる成果を提示してください。途中までなら、完了した内容と不足している情報を具体的に示してください。',
    deliverTitle: 'セッション復旧：現在の成果を提示',
    stoppedTitle: 'セッション復旧を一時停止しました',
    limit: 'モデルが再び反復しました。既存の出力と確認済みのツール結果から手動で続けられます。',
    tool: '結果が未確認のツールがあります。状態を確認してから再開してください。',
    paused: '反復を打ち切り、進捗を保持しました。手動での再開を待っています。',
    'no-output': '復旧後に新しい応答や確認済みのツール結果が得られませんでした。進捗は保持されています。',
  },
} as const;

export function isReasoningOnly(content: readonly ContentBlock[]): boolean {
  return content.some(block => block.type === 'reasoning') && content.every(block =>
    block.type === 'reasoning' || (block.type === 'text' && block.text.trim() === ''),
  );
}

export function isReasoningReplacement(session: Session, event: SessionEvent<'user/message'>): boolean {
  const op = event.surfaceOp;
  if (event.data.source.kind !== STREAM_NOTICE_SOURCE || typeof op !== 'object' || op === null) return false;
  const start = 'startSeq' in op ? op.startSeq as SessionSeq : op.start;
  const end = 'endSeq' in op ? op.endSeq : op.end;
  if (start !== end || start === undefined) return false;
  const original = session.eventAt(start);
  return original?.type === 'assistant/message' && isReasoningOnly(original.data.message.content);
}

/** Replace only the model-facing node. The original event and its provider stream stay in the log. */
export function omitReasoning(
  session: Session, event: SessionEvent<'assistant/message'>, notice: SessionEvent<'user/message'>['data'],
): boolean {
  if (event.surfaceOp !== 'append' || !isReasoningOnly(event.data.message.content) ||
      !session.surface.nodes.includes(event.seq)) return false;
  const seq = event.seq;
  const modern = { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] };
  try {
    session.append('user/message', notice, modern as unknown as SurfaceIntent);
  } catch (error) {
    // Older hosts use start/end. A failed validation does not append an event.
    if (!session.surface.nodes.includes(seq)) return true;
    if (!(error instanceof Error) || !/replace|surface|seq/i.test(error.message)) throw error;
    session.append('user/message', notice, { surfaceOp: { op: 'replace', start: seq, end: seq }, sourceEventSeqs: [seq] });
  }
  return true;
}

/** Recheck only recent, still-visible reasoning-only steps with real recorded deltas. */
export function recentReasoningLoops(session: Session, before: SessionSeq): SessionEvent<'assistant/message'>[] {
  const candidates: SessionEvent<'assistant/message'>[] = [];
  let remainingChars = 128_000;
  for (const seq of session.surface.nodes.slice(-160).reverse()) {
    if (seq >= before) continue;
    const event = session.eventAt(seq);
    if (event?.type !== 'assistant/message' || event.surfaceOp !== 'append' ||
        !isReasoningOnly(event.data.message.content)) continue;
    const stream = (event.data as { stream?: Array<{ type: string; texts?: string[] }> }).stream;
    if (!Array.isArray(stream)) continue;
    const detector = new ReasoningLoopBreaker(LOOP_DETECTION_DEFAULTS);
    for (const record of stream) {
      if (record.type !== 'reasoning-chunks' || !Array.isArray(record.texts)) continue;
      for (const text of record.texts) {
        if (typeof text !== 'string') continue;
        remainingChars -= text.length;
        if (remainingChars < 0) return candidates;
        if (detector.push(text)) break;
      }
      if (detector.tripped) break;
    }
    if (detector.tripped) candidates.push(event);
    if (candidates.length >= 8) break;
  }
  return candidates;
}
