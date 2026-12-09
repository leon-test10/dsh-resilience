// Runtime-independent entry for offline diagnostics. This must stay free of DSH imports.
export * from './vendor/loop-detector.ts';
export { ShortReasoningLoop, StreamLoopMonitor } from './host/loop-monitor.ts';
export { LOOP_DETECTION_DEFAULTS, resolveLoopDetection } from './shared/loop-detection.ts';
