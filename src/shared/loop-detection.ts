import type { Config, ResolvedConfig } from '../vendor/loop-detector.ts';

export type LoopDetectionSettings = Config & { shortPhraseLoop?: boolean };
export type LoopDetectionConfig = ResolvedConfig & { shortPhraseLoop: boolean };

export const LOOP_DETECTION_DEFAULTS: LoopDetectionConfig = {
  maxThinkingSteps: 3,
  minReasoningChars: 2048,
  similarityThreshold: 0.8,
  escalate: 'steer',
  maxFires: 4,
  cancelCause: 'thinking-loop',
  maxRepeatedText: 60,
  maxRepeatedCycleChars: 512,
  minRepeatedCycleChars: 256,
  maxRepeatedReasoningCycleChars: 512,
  minRepeatedReasoningCycleChars: 512,
  maxRepeatedReasoningLineChars: 2048,
  minRepeatedReasoningLineCoverage: 0.6,
  minRepeatedReasoningLineConcentration: 4,
  maxRepeatedTextLineChars: 2048,
  minRepeatedTextLineCoverage: 0.6,
  minRepeatedTextLineConcentration: 4,
  breakCode: 'REPETITIVE_OUTPUT',
  breakCorrection: true,
  resumeAfterBreak: true,
  shortPhraseLoop: false,
};

const integerLimits = {
  maxThinkingSteps: [2, 100], minReasoningChars: [256, 1_000_000], maxFires: [1, 100],
  maxRepeatedText: [0, 10_000], maxRepeatedCycleChars: [0, 4096], minRepeatedCycleChars: [2, 65_536],
  maxRepeatedReasoningCycleChars: [0, 4096], minRepeatedReasoningCycleChars: [2, 65_536],
  maxRepeatedReasoningLineChars: [0, 1_000_000], maxRepeatedTextLineChars: [0, 1_000_000],
} as const;

export function resolveLoopDetection(settings: LoopDetectionSettings | undefined): LoopDetectionConfig {
  const result = { ...LOOP_DETECTION_DEFAULTS };
  if (!settings) return result;
  for (const key of Object.keys(integerLimits) as (keyof typeof integerLimits)[]) {
    const value = settings[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const [min, max] = integerLimits[key];
    result[key] = Math.max(min, Math.min(max, Math.trunc(value)));
  }
  for (const key of ['similarityThreshold', 'minRepeatedReasoningLineCoverage', 'minRepeatedTextLineCoverage',
    'minRepeatedReasoningLineConcentration', 'minRepeatedTextLineConcentration'] as const) {
    const value = settings[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = Math.max(0, Math.min(key.endsWith('Concentration') ? 100 : 1, value));
    }
  }
  for (const key of ['cancelCause', 'breakCode'] as const) {
    const value = settings[key];
    if (typeof value === 'string' && value.trim()) result[key] = value.trim().slice(0, 100);
  }
  for (const key of ['breakCorrection', 'resumeAfterBreak', 'shortPhraseLoop'] as const) {
    const value = settings[key];
    if (typeof value === 'boolean') result[key] = value;
  }
  if (settings.escalate === 'warn' || settings.escalate === 'steer' || settings.escalate === 'cancel') {
    result.escalate = settings.escalate;
  }
  return result;
}
