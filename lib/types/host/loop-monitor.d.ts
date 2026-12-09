import { type BreakRule } from '../vendor/loop-detector.ts';
import type { LoopDetectionConfig } from '../shared/loop-detection.ts';
/** Catch a shuffled pool of short reasoning sentences even without newlines. */
export declare class ShortReasoningLoop {
    private tail;
    private charsSinceCheck;
    push(text: string): number;
}
export type StreamLoopHit = {
    rule: BreakRule | 'reasoning-short-phrases';
    repeatedChars: number;
    prefixToKeep: boolean;
};
/** One monitor per provider request. Cross-request tracking stays in LoopDetector. */
export declare class StreamLoopMonitor {
    private readonly config;
    private readonly reasoning;
    private readonly visible;
    private readonly short;
    constructor(config: LoopDetectionConfig);
    observe(channel: 'reasoning' | 'text', text: string): StreamLoopHit | undefined;
}
