import type { Config, ResolvedConfig } from '../vendor/loop-detector.ts';
export type LoopDetectionSettings = Config & {
    shortPhraseLoop?: boolean;
};
export type LoopDetectionConfig = ResolvedConfig & {
    shortPhraseLoop: boolean;
};
export declare const LOOP_DETECTION_DEFAULTS: LoopDetectionConfig;
export declare function resolveLoopDetection(settings: LoopDetectionSettings | undefined): LoopDetectionConfig;
