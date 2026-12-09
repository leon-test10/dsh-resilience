import { ReasoningLoopBreaker, TextRepetitionDetector, type BreakRule } from '../vendor/loop-detector.ts';
import type { LoopDetectionConfig } from '../shared/loop-detection.ts';

const SHORT_WINDOW = 16;
const SHORT_TAIL = 1600;
// A streamed chunk may end midway through the next repeated phrase.
const REPEATED_LET_ME = /(?:\blet[ \t]+me\b[\s,.。;:!?…]*){8,}(?:l|le|let|let[ \t]+m?)?$/iu;
const FILLER = /^(?:let me\b|i(?:'ll| will)\b|wait\b|actually\b|(?:go|ok(?:ay)?|now|writing|executing|doing|done|outputting|proceed|start)$|(?:好|好的|开始|执行|继续|马上|等一下|输出|写|做)$)/iu;

/** Catch a shuffled pool of short reasoning sentences even without newlines. */
export class ShortReasoningLoop {
  private tail = '';
  private charsSinceCheck = 0;

  push(text: string): number {
    this.tail = (this.tail + text).slice(-SHORT_TAIL);
    this.charsSinceCheck += text.length;
    if (this.charsSinceCheck < 24) return 0;
    this.charsSinceCheck = 0;
    const repeated = this.tail.match(REPEATED_LET_ME);
    if (repeated) return repeated[0].length;
    const sentences = [...this.tail.matchAll(/[^.!?。！？\r\n]+(?:[.!?。！？]+|\r?\n)/gu)]
      .filter(match => /[\p{L}\p{N}]/u.test(match[0]));
    const recent = sentences.slice(-SHORT_WINDOW);
    if (recent.length < SHORT_WINDOW || this.tail.length - (recent.at(-1)!.index! + recent.at(-1)![0].length) > 48) return 0;
    const phrases = recent.map(match => match[0].slice(0, -1).trim().toLowerCase().replace(/[.!?。！？\s]+$/gu, ''));
    // A small vocabulary of repeated intentions is evidence. Merely beginning
    // many different sentences with “Let me” is normal planning.
    if (phrases.some(phrase => phrase.length > 54 || !FILLER.test(phrase))) return 0;
    if (new Set(phrases).size > 4) return 0;
    return this.tail.length - recent[0]!.index!;
  }
}

export type StreamLoopHit = { rule: BreakRule | 'reasoning-short-phrases'; repeatedChars: number; prefixToKeep: boolean };

/** One monitor per provider request. Cross-request tracking stays in LoopDetector. */
export class StreamLoopMonitor {
  private readonly reasoning: ReasoningLoopBreaker;
  private readonly visible: TextRepetitionDetector;
  private readonly short = new ShortReasoningLoop();

  constructor(private readonly config: LoopDetectionConfig) {
    this.reasoning = new ReasoningLoopBreaker(config);
    this.visible = new TextRepetitionDetector(config);
  }

  observe(channel: 'reasoning' | 'text', text: string): StreamLoopHit | undefined {
    const detector = channel === 'reasoning' ? this.reasoning : this.visible;
    if (detector.push(text) && detector.trippedBy) {
      return {
        rule: detector.trippedBy,
        repeatedChars: detector.repeatedChars,
        prefixToKeep: detector.trippedBy !== 'reasoning-lines' && detector.trippedBy !== 'text-lines',
      };
    }
    if (channel === 'reasoning' && this.config.shortPhraseLoop) {
      const repeatedChars = this.short.push(text);
      if (repeatedChars > 0) return { rule: 'reasoning-short-phrases', repeatedChars, prefixToKeep: true };
    }
  }
}
