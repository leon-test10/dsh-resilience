import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session/types';
export declare const STREAM_NOTICE_SOURCE = "plugin:dsh-resilience-guard";
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'plugin:dsh-resilience-guard': {
            kind: typeof STREAM_NOTICE_SOURCE;
            form: 'notice';
            summary: string;
        };
    }
}
export type StreamRecoveryStop = 'limit' | 'tool' | 'paused' | 'no-output';
export interface StreamRecovery {
    turn: number;
    epoch: number;
    attempts: number;
    awaitingStep: boolean;
    progressed: boolean;
    pending?: {
        channel: 'reasoning' | 'text';
        message?: SessionEvent<'assistant/message'>;
    };
    stopped?: StreamRecoveryStop;
}
export declare const STREAM_RECOVERY_COPY: {
    readonly zh: {
        readonly omitted: "已从模型上下文省略一段未产生结果的重复推理。";
        readonly omittedTitle: "已省略重复推理";
        readonly progress: "继续原任务，从已确认的结果出发，完成一个可以验证的下一步。如果已有结果足够，请直接交付。请复用已完成的工具结果。";
        readonly progressTitle: "会话恢复：推进下一步";
        readonly deliver: "根据原任务和已确认的结果，先交付现在能用的成果。若只能部分完成，请给出已完成的部分和继续所需的具体信息。请避免重复已完成的操作。";
        readonly deliverTitle: "会话恢复：交付已有成果";
        readonly stoppedTitle: "会话恢复已暂停";
        readonly limit: "模型再次陷入复读。已保留正文和已确认的工具结果，可从当前进度继续。";
        readonly tool: "有工具执行结果尚未确认。请核验其状态后从当前进度继续。";
        readonly paused: "已截断重复输出并保留已有进度。当前会话等待手动继续。";
        readonly 'no-output': "恢复后未获得新的正文或已确认的工具结果。已保留当前进度。";
    };
    readonly en: {
        readonly omitted: "Repetitive reasoning from a step with no usable output was omitted from model context.";
        readonly omittedTitle: "Repetitive reasoning omitted";
        readonly progress: "Continue the original task from the confirmed results. Take one concrete, verifiable step, or deliver the result now if the evidence is sufficient. Reuse completed tool results.";
        readonly progressTitle: "Session Recovery: take the next step";
        readonly deliver: "Use the original task and the confirmed evidence to give a usable result now. If blocked, report the completed portion and exactly what is still needed. Avoid repeating completed operations.";
        readonly deliverTitle: "Session Recovery: deliver available results";
        readonly stoppedTitle: "Session Recovery paused";
        readonly limit: "The model started repeating again. Existing output and confirmed tool results are available for a manual continuation.";
        readonly tool: "A tool outcome is still unconfirmed. Check its state before continuing from the current progress.";
        readonly paused: "Repetitive output was cut and existing progress was kept. The conversation is waiting for you.";
        readonly 'no-output': "Recovery produced no new reply or confirmed tool result. Existing progress was kept.";
    };
    readonly ru: {
        readonly omitted: "Повторяющиеся рассуждения шага без результата исключены из контекста модели.";
        readonly omittedTitle: "Повторяющиеся рассуждения исключены";
        readonly progress: "Продолжите исходную задачу с подтверждённых результатов. Выполните один проверяемый шаг или сразу выдайте результат, если данных достаточно. Используйте уже полученные результаты инструментов.";
        readonly progressTitle: "Восстановление: следующий шаг";
        readonly deliver: "Предоставьте доступную часть результата по исходной задаче. Укажите, что уже сделано и каких данных не хватает. Используйте результаты завершённых действий.";
        readonly deliverTitle: "Восстановление: доступный результат";
        readonly stoppedTitle: "Восстановление приостановлено";
        readonly limit: "Модель снова начала повторяться. Ответы и подтверждённые результаты инструментов сохранены для ручного продолжения.";
        readonly tool: "Результат одного из инструментов ещё неизвестен. Проверьте его перед продолжением.";
        readonly paused: "Повторяющийся вывод прерван. Прогресс сохранён, сессия ждёт ручного продолжения.";
        readonly 'no-output': "Восстановление не дало нового ответа или подтверждённого результата. Текущий прогресс сохранён.";
    };
    readonly ja: {
        readonly omitted: "結果が得られなかったステップの反復推論をモデルのコンテキストから除外しました。";
        readonly omittedTitle: "反復推論を除外しました";
        readonly progress: "確認済みの結果から元のタスクを続け、検証できる次の一手を実行してください。情報が十分なら成果を提示し、完了したツールの結果を再利用してください。";
        readonly progressTitle: "セッション復旧：次の一手";
        readonly deliver: "元の依頼と確認済みの結果を使って、今すぐ利用できる成果を提示してください。途中までなら、完了した内容と不足している情報を具体的に示してください。";
        readonly deliverTitle: "セッション復旧：現在の成果を提示";
        readonly stoppedTitle: "セッション復旧を一時停止しました";
        readonly limit: "モデルが再び反復しました。既存の出力と確認済みのツール結果から手動で続けられます。";
        readonly tool: "結果が未確認のツールがあります。状態を確認してから再開してください。";
        readonly paused: "反復を打ち切り、進捗を保持しました。手動での再開を待っています。";
        readonly 'no-output': "復旧後に新しい応答や確認済みのツール結果が得られませんでした。進捗は保持されています。";
    };
};
export declare function isReasoningOnly(content: readonly ContentBlock[]): boolean;
export declare function isReasoningReplacement(session: Session, event: SessionEvent<'user/message'>): boolean;
/** Replace only the model-facing node. The original event and its provider stream stay in the log. */
export declare function omitReasoning(session: Session, event: SessionEvent<'assistant/message'>, notice: SessionEvent<'user/message'>['data']): boolean;
/** Recheck only recent, still-visible reasoning-only steps with real recorded deltas. */
export declare function recentReasoningLoops(session: Session, before: SessionSeq): SessionEvent<'assistant/message'>[];
