// src/vendor/loop-detector.ts
var GRAM_SIZE = 4;
var CYCLE_CHECK_STRIDE = 32;
var LINE_MIN_CHARS = 2;
var PhrasePool = class {
  constructor() {
    /** How many times each counted line has been seen. */
    this.counts = /* @__PURE__ */ new Map();
    /** Characters sitting in counted lines. */
    this.total = 0;
    /** Characters sitting in lines that have been seen more than once. */
    this.repeat = 0;
    /** Total sightings of counted lines (the denominator of the concentration). */
    this.instances = 0;
    /** Trailing text not yet terminated by a newline. */
    this.partial = "";
  }
  /** The repeated mass so far, for the break report. */
  get repeatedChars() {
    return this.repeat;
  }
  /** Fold one delta in, counting only the lines it completes. */
  push(text) {
    this.partial += text;
    let idx;
    while ((idx = this.partial.indexOf("\n")) >= 0) {
      this.addLine(this.partial.slice(0, idx).trim());
      this.partial = this.partial.slice(idx + 1);
    }
  }
  /**
   * Whether the accumulated pool has crossed every threshold.
   *
   * @param minRepeat - characters that must sit in repeated lines.
   * @param minCoverage - share of counted characters that must be repeated.
   * @param minConcentration - average sightings per distinct line. Coverage alone
   *   cannot tell a phrase pool from one long block quoted twice; see
   *   {@link Config.minRepeatedReasoningLineConcentration}.
   */
  tripped(minRepeat, minCoverage, minConcentration) {
    if (this.repeat < minRepeat) return false;
    if (this.total === 0) return false;
    if (this.repeat / this.total < minCoverage) return false;
    if (this.counts.size === 0) return false;
    return this.instances / this.counts.size >= minConcentration;
  }
  /**
   * Fold one complete line into the running counts.
   *
   * The repeat mass is maintained rather than recomputed: on the *second*
   * sighting of a line both copies become repetition, hence `* 2`, and every
   * sighting after that adds one more copy. Lines below {@link LINE_MIN_CHARS}
   * are dropped entirely so they never enter the denominator either.
   *
   * @param line - the trimmed line.
   */
  addLine(line) {
    if (line.length < LINE_MIN_CHARS) return;
    const prev = this.counts.get(line) ?? 0;
    this.counts.set(line, prev + 1);
    this.total += line.length;
    this.instances += 1;
    if (prev === 1) this.repeat += line.length * 2;
    else if (prev > 1) this.repeat += line.length;
  }
};
function grams(text, size = GRAM_SIZE) {
  const out = /* @__PURE__ */ new Set();
  for (let i = 0; i + size <= text.length; i++) out.add(text.slice(i, i + size));
  return out;
}
function repeatRatio(reasoning) {
  if (reasoning.length < 16) return 0;
  const k = Math.min(GRAM_SIZE, Math.max(2, Math.floor(reasoning.length / 16)));
  let repeated = 0;
  let total = 0;
  const seen = /* @__PURE__ */ new Set();
  for (let i = 0; i + k <= reasoning.length; i++) {
    const gram = reasoning.slice(i, i + k);
    total++;
    if (seen.has(gram)) repeated++;
    else seen.add(gram);
  }
  return total === 0 ? 0 : repeated / total;
}
function containment(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const gram of small) if (large.has(gram)) shared++;
  return shared / small.size;
}
var LoopDetector = class {
  /**
   * @param config - the resolved plugin configuration.
   */
  constructor(config) {
    this.config = config;
    this.stalled = 0;
    this.fires = 0;
  }
  /** The stalled-run length that would trigger the next reaction. */
  get threshold() {
    return this.config.maxThinkingSteps;
  }
  /** How many reactions have fired for this agent so far. */
  get fired() {
    return this.fires;
  }
  /**
   * Observe one completed model call.
   *
   * ## Why there is no intra-call ratio rule here
   *
   * An earlier version added a third reason, `low-entropy`: `repeatRatio` at or
   * above `0.5` on a call that did produce output. It was removed after being
   * measured on a real 4380-record session, where it fired **12 times and not
   * once on a loop**:
   *
   *  - Of the 36 calls it judged across those 12 fires, **33 (92 %)** were calls
   *    that had just made a tool call — `edit`, `write`, `read`, `grep`, `pwsh`.
   *    **Zero** were calls that produced neither output nor a tool call.
   *  - Across the whole session, on the 152 calls that produced output, it fired
   *    on **91 (59.9 %)**.
   *  - No threshold rescues it: the highest ratio on a productive call is
   *    **0.797** and the lowest on a reasoning-only call is **0.308**, so the
   *    ranges overlap and no cut-off separates them. At `0.5` it flags 60 % of
   *    productive calls; at `0.8` it flags none but also misses half the real
   *    bleeds.
   *  - The reason is arithmetic, not tuning. `repeatRatio` counts 4-grams
   *    already seen; the distinct 4-gram count of natural language saturates, so
   *    the ratio is pushed up by **length**. Scoring one continuous
   *    non-repeating English document at growing prefixes gives 0.290 at 2048
   *    characters, 0.495 at 8000, 0.629 at 20 000 — and the repo's own
   *    `README_EN.md` and `src/index.ts` score 0.54-0.65, i.e. above the
   *    threshold, while a genuine periodic loop scores 0.994-0.999. Spearman
   *    rho(length, ratio) = 0.606.
   *
   * So the rule was not a loop detector but a "reasoning longer than roughly
   * 8000 characters" detector. Its cost was not only the wrong steers: `fires` is
   * a per-agent budget, so four false positives exhausted `maxFires` and left the
   * guard silent for the rest of the process — the failure recorded in
   * {@link ReasoningLoopBreaker}'s calibration notes, where the three real bleeds
   * of a reproduction drew no reaction at all.
   *
   * The two reasons that remain are both structural and were clean on the same
   * data: `reasoning-only` fired on 0 of 152 productive calls, and
   * `repeated-material` needs 80 % of the previous call's distinct material
   * restated.
   *
   * @param step - the call's output shape and reasoning text.
   * @returns the reason it counted as stalled, or `undefined` when it was progress.
   */
  observe(step) {
    if (step.reasoning.length < this.config.minReasoningChars) return void 0;
    const current = grams(step.reasoning);
    const repeated = this.previous !== void 0 && this.config.similarityThreshold > 0 && containment(this.previous, current) >= this.config.similarityThreshold;
    this.previous = current;
    const reason = !step.hasOutput ? "reasoning-only" : repeated ? "repeated-material" : void 0;
    if (reason === void 0) {
      this.stalled = 0;
      this.lastReason = void 0;
      return void 0;
    }
    this.stalled += 1;
    this.lastReason = reason;
    return reason;
  }
  /**
   * Whether a reaction is due now, consuming one fire when it is.
   *
   * A single intervention often does not break a strong loop, so a fire resets
   * the run counter (another full run of stalled calls is needed) and is capped
   * by `maxFires` so the guard cannot intervene forever.
   *
   * @returns the reason to report in the reaction, or `undefined` when no reaction is due.
   */
  takeFire() {
    if (this.stalled < this.config.maxThinkingSteps) return void 0;
    if (this.fires >= this.config.maxFires) return void 0;
    this.fires += 1;
    this.stalled = 0;
    const reason = this.lastReason ?? "reasoning-only";
    this.lastReason = void 0;
    return reason;
  }
  /** Forget every observation (used when a loop is judged broken by real output). */
  reset() {
    this.stalled = 0;
    this.previous = void 0;
    this.lastReason = void 0;
  }
};
function countRepeatedText(texts) {
  const last = texts.at(-1);
  if (last === void 0) return 0;
  const normalized = last.trim();
  let run = 0;
  for (let i = texts.length - 1; i >= 0; i--) {
    if (texts[i].trim() !== normalized) break;
    run++;
  }
  return run;
}
function trailingRunLength(text) {
  const len = text.length;
  if (len === 0) return 0;
  const last = text[len - 1];
  let run = 1;
  while (run < len && text[len - 1 - run] === last) run++;
  return run;
}
function trailingCycle(text, maxPeriod, minSpan) {
  if (maxPeriod < 1) return 0;
  const len = text.length;
  const tailRun = trailingRunLength(text);
  for (let period = 1; period <= maxPeriod; period++) {
    if (tailRun >= period) continue;
    const need = Math.max(minSpan, 2 * period) - period;
    const limit = Math.min(len - period, need);
    let matched = 0;
    while (matched < limit && text[len - period - 1 - matched] === text[len - 1 - matched]) matched++;
    if (matched >= need) return matched + period;
  }
  return 0;
}
function periodicTailSpan(text, maxPeriod, minSpan) {
  if (maxPeriod < 1) return 0;
  const len = text.length;
  const tailRun = trailingRunLength(text);
  for (let period = 1; period <= maxPeriod; period++) {
    if (tailRun >= period) continue;
    const need = Math.max(minSpan, 2 * period) - period;
    const limit = len - period;
    let matched = 0;
    while (matched < limit && text[len - period - 1 - matched] === text[len - 1 - matched]) matched++;
    if (matched >= need) return matched + period;
  }
  return 0;
}
var ReasoningLoopBreaker = class {
  /**
   * @param config - the resolved plugin configuration.
   */
  constructor(config) {
    this.config = config;
    this.broken = false;
    this.chars = 0;
    this.reasoning = "";
    this.lastCycleCheck = 0;
    /** The phrase-pool accumulator for the `reasoning-lines` rule. */
    this.pool = new PhrasePool();
    /** Repetition size recorded by whichever rule tripped. */
    this.repeated = 0;
  }
  /** Whether the breaker has already fired for this call. */
  get tripped() {
    return this.broken;
  }
  /** Which rule fired, for the log line and for tests. */
  get trippedBy() {
    return this.trippedRule;
  }
  /**
   * How much of this call was repetition, in characters.
   *
   * NOT the same as {@link emittedChars}: that is the call's total length, and
   * most of a real call is new material even when it bleeds. Reporting the total
   * as "repeated" overstated the repetition by **1.6x to 10.1x** across 17
   * measured firings (median 1.9x), which matters because the notice's whole
   * purpose is to tell the model how long it has been going in circles.
   *
   * Each rule reports its own measure:
   *
   *  - `reasoning-lines` -> {@link lineRepeat}, the mass sitting in repeated lines;
   *  - `reasoning-cycle` -> the periodic span {@link trailingCycle} returned.
   */
  get repeatedChars() {
    return this.repeated;
  }
  /** Reasoning characters observed so far in this call (the call's total length). */
  get emittedChars() {
    return this.chars;
  }
  /**
   * Observe one `reasoning-delta` payload.
   *
   * @param text - the delta's text.
   * @returns `true` exactly once, on the delta that trips a rule.
   */
  push(text) {
    if (this.broken) return false;
    this.chars += text.length;
    this.reasoning += text;
    if (this.pushLines(text)) {
      this.broken = true;
      this.trippedRule = "reasoning-lines";
      this.repeated = this.pool.repeatedChars;
      return true;
    }
    if (this.config.maxRepeatedReasoningCycleChars <= 0) return false;
    if (this.reasoning.length - this.lastCycleCheck < CYCLE_CHECK_STRIDE) return false;
    this.lastCycleCheck = this.reasoning.length;
    const span = trailingCycle(
      this.reasoning,
      this.config.maxRepeatedReasoningCycleChars,
      this.config.minRepeatedReasoningCycleChars
    );
    if (span === 0) return false;
    this.broken = true;
    this.trippedRule = "reasoning-cycle";
    this.repeated = periodicTailSpan(
      this.reasoning,
      this.config.maxRepeatedReasoningCycleChars,
      this.config.minRepeatedReasoningCycleChars
    ) || span;
    return true;
  }
  /**
   * The line-repeat rule: a bleed that recombines a small pool of phrases.
   *
   * Verbatim periodicity ({@link trailingCycle}) only catches a bleed whose unit
   * repeats in the same order every time. A real reproduction broke that
   * assumption: 330 188 reasoning characters drawn from roughly eleven sentences
   * — `Let me read the section.` / `Executing.` / `Go.` / `Now.` / `Writing.` /
   * `OK.` / `Let me write.` — **reshuffled** each pass, so no period exists at
   * any cap (measured: 0 at every cap from 64 to 4096, and the minimum period of
   * the trailing 8192 characters was 6767, i.e. none). The cycle rule was blind
   * to it and the turn ran to 330 188 characters until the user aborted.
   *
   * What such a bleed *does* have is a tiny line vocabulary. Counting how much
   * of the text sits in lines already seen separates it cleanly, and the two
   * rules are complementary rather than redundant: short-phrase bleeds (`Go.`,
   * `OK.` — under {@link LINE_MIN_CHARS}) are the cycle rule's job, long-phrase
   * pools are this one's.
   *
   * Calibrated on 146 real reasoning calls (17 aborted bleeds, 119 calls that
   * produced text or a tool call): the shipped thresholds catch the bleed at
   * **4096 characters — 1.2 % of its 330 188** — with **zero false positives on
   * all 119 producing calls**, and zero across every parameter set in the sweep
   * that this one was chosen from.
   *
   * ## What that control set could not see
   *
   * The 119-call control contains only calls that **produced output**, so it
   * structurally excludes reasoning-only calls — which is exactly where a
   * planning call that quotes code lives. Re-measured over every session on this
   * machine (85 firings), the coverage threshold alone fires on 12 calls that are
   * quoting a code block before and after an edit rather than bleeding, with a
   * vocabulary of 1.4-2.5 sightings per line. One of them was cut for real, at
   * character 3712 of 3713 — see
   * {@link Config.minRepeatedReasoningLineConcentration} for the guard that
   * separates the two shapes and the margin it leaves.
   *
   * Incremental, so the rule stays linear in emitted characters: only complete
   * lines are counted, and each line is folded in exactly once.
   *
   * @param text - the delta's text.
   * @returns `true` when the repeated mass crosses every threshold.
   */
  pushLines(text) {
    if (this.config.maxRepeatedReasoningLineChars <= 0) return false;
    this.pool.push(text);
    return this.pool.tripped(
      this.config.maxRepeatedReasoningLineChars,
      this.config.minRepeatedReasoningLineCoverage,
      this.config.minRepeatedReasoningLineConcentration
    );
  }
};
var TextRepetitionDetector = class {
  /**
   * @param config - the resolved plugin configuration.
   */
  constructor(config) {
    this.config = config;
    this.texts = [];
    this.broken = false;
    this.visible = "";
    this.lastCycleCheck = 0;
    /** Repetition size recorded by whichever rule tripped. */
    this.repeated = 0;
    /** The phrase-pool accumulator for the `text-lines` rule. */
    this.pool = new PhrasePool();
    /** How many characters the call had emitted when the breaker tripped. */
    this.chars = 0;
  }
  /** Whether the breaker has already fired for this call. */
  get tripped() {
    return this.broken;
  }
  /** Which rule fired, for the log line and for tests. */
  get trippedBy() {
    return this.reason;
  }
  /**
   * How much of this call's visible output was repetition, in characters.
   *
   * Distinct from {@link emittedChars}, which is the call's total output. The
   * two are far apart on a real bleed: a call can emit thousands of characters of
   * new material before its tail starts cycling, and the notice must report the
   * repetition, not the total.
   *
   * Each rule reports its own measure:
   *
   *  - `identical-chunks` -> the trailing run of identical deltas;
   *  - `repeating-cycle` -> the periodic span {@link trailingCycle} returned.
   */
  get repeatedChars() {
    return this.repeated;
  }
  /** Visible-output characters observed so far in this call. */
  get emittedChars() {
    return this.chars;
  }
  /**
   * Observe one `text-delta` payload.
   *
   * @param text - the delta's text.
   * @returns `true` exactly once, on the delta that completes the run.
   */
  push(text) {
    if (this.broken) return false;
    this.chars += text.length;
    if (this.config.maxRepeatedText <= 0 && this.config.maxRepeatedCycleChars <= 0 && this.config.maxRepeatedTextLineChars <= 0) return false;
    this.texts.push(text);
    if (this.config.maxRepeatedText > 0 && this.texts.length >= this.config.maxRepeatedText && countRepeatedText(this.texts) >= this.config.maxRepeatedText) {
      this.broken = true;
      this.reason = "identical-chunks";
      this.repeated = countRepeatedText(this.texts) * text.length;
      return true;
    }
    if (this.config.maxRepeatedTextLineChars > 0) {
      this.pool.push(text);
      if (this.pool.tripped(
        this.config.maxRepeatedTextLineChars,
        this.config.minRepeatedTextLineCoverage,
        this.config.minRepeatedTextLineConcentration
      )) {
        this.broken = true;
        this.reason = "text-lines";
        this.repeated = this.pool.repeatedChars;
        return true;
      }
    }
    if (this.config.maxRepeatedCycleChars <= 0) return false;
    this.visible += text;
    if (this.visible.length - this.lastCycleCheck < CYCLE_CHECK_STRIDE) return false;
    this.lastCycleCheck = this.visible.length;
    const span = trailingCycle(this.visible, this.config.maxRepeatedCycleChars, this.config.minRepeatedCycleChars);
    if (span === 0) return false;
    this.broken = true;
    this.reason = "repeating-cycle";
    this.repeated = periodicTailSpan(
      this.visible,
      this.config.maxRepeatedCycleChars,
      this.config.minRepeatedCycleChars
    ) || span;
    return true;
  }
};

// src/host/loop-monitor.ts
var SHORT_WINDOW = 16;
var SHORT_TAIL = 1600;
var REPEATED_LET_ME = /(?:\blet[ \t]+me\b[\s,.。;:!?…]*){8,}(?:l|le|let|let[ \t]+m?)?$/iu;
var FILLER = /^(?:let me\b|i(?:'ll| will)\b|wait\b|actually\b|(?:go|ok(?:ay)?|now|writing|executing|doing|done|outputting|proceed|start)$|(?:好|好的|开始|执行|继续|马上|等一下|输出|写|做)$)/iu;
var ShortReasoningLoop = class {
  constructor() {
    this.tail = "";
    this.charsSinceCheck = 0;
  }
  push(text) {
    this.tail = (this.tail + text).slice(-SHORT_TAIL);
    this.charsSinceCheck += text.length;
    if (this.charsSinceCheck < 24) return 0;
    this.charsSinceCheck = 0;
    const repeated = this.tail.match(REPEATED_LET_ME);
    if (repeated) return repeated[0].length;
    const sentences = [...this.tail.matchAll(/[^.!?。！？\r\n]+(?:[.!?。！？]+|\r?\n)/gu)].filter((match) => /[\p{L}\p{N}]/u.test(match[0]));
    const recent = sentences.slice(-SHORT_WINDOW);
    if (recent.length < SHORT_WINDOW || this.tail.length - (recent.at(-1).index + recent.at(-1)[0].length) > 48) return 0;
    const phrases = recent.map((match) => match[0].slice(0, -1).trim().toLowerCase().replace(/[.!?。！？\s]+$/gu, ""));
    if (phrases.some((phrase) => phrase.length > 54 || !FILLER.test(phrase))) return 0;
    if (new Set(phrases).size > 4) return 0;
    return this.tail.length - recent[0].index;
  }
};
var StreamLoopMonitor = class {
  constructor(config) {
    this.config = config;
    this.short = new ShortReasoningLoop();
    this.reasoning = new ReasoningLoopBreaker(config);
    this.visible = new TextRepetitionDetector(config);
  }
  observe(channel, text) {
    const detector = channel === "reasoning" ? this.reasoning : this.visible;
    if (detector.push(text) && detector.trippedBy) {
      return {
        rule: detector.trippedBy,
        repeatedChars: detector.repeatedChars,
        prefixToKeep: detector.trippedBy !== "reasoning-lines" && detector.trippedBy !== "text-lines"
      };
    }
    if (channel === "reasoning" && this.config.shortPhraseLoop) {
      const repeatedChars = this.short.push(text);
      if (repeatedChars > 0) return { rule: "reasoning-short-phrases", repeatedChars, prefixToKeep: true };
    }
  }
};

// src/shared/loop-detection.ts
var LOOP_DETECTION_DEFAULTS = {
  maxThinkingSteps: 3,
  minReasoningChars: 2048,
  similarityThreshold: 0.8,
  escalate: "steer",
  maxFires: 4,
  cancelCause: "thinking-loop",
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
  breakCode: "REPETITIVE_OUTPUT",
  breakCorrection: true,
  resumeAfterBreak: true,
  shortPhraseLoop: false
};
var integerLimits = {
  maxThinkingSteps: [2, 100],
  minReasoningChars: [256, 1e6],
  maxFires: [1, 100],
  maxRepeatedText: [0, 1e4],
  maxRepeatedCycleChars: [0, 4096],
  minRepeatedCycleChars: [2, 65536],
  maxRepeatedReasoningCycleChars: [0, 4096],
  minRepeatedReasoningCycleChars: [2, 65536],
  maxRepeatedReasoningLineChars: [0, 1e6],
  maxRepeatedTextLineChars: [0, 1e6]
};
function resolveLoopDetection(settings) {
  const result = { ...LOOP_DETECTION_DEFAULTS };
  if (!settings) return result;
  for (const key of Object.keys(integerLimits)) {
    const value = settings[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const [min, max] = integerLimits[key];
    result[key] = Math.max(min, Math.min(max, Math.trunc(value)));
  }
  for (const key of [
    "similarityThreshold",
    "minRepeatedReasoningLineCoverage",
    "minRepeatedTextLineCoverage",
    "minRepeatedReasoningLineConcentration",
    "minRepeatedTextLineConcentration"
  ]) {
    const value = settings[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      result[key] = Math.max(0, Math.min(key.endsWith("Concentration") ? 100 : 1, value));
    }
  }
  for (const key of ["cancelCause", "breakCode"]) {
    const value = settings[key];
    if (typeof value === "string" && value.trim()) result[key] = value.trim().slice(0, 100);
  }
  for (const key of ["breakCorrection", "resumeAfterBreak", "shortPhraseLoop"]) {
    const value = settings[key];
    if (typeof value === "boolean") result[key] = value;
  }
  if (settings.escalate === "warn" || settings.escalate === "steer" || settings.escalate === "cancel") {
    result.escalate = settings.escalate;
  }
  return result;
}
export {
  GRAM_SIZE,
  LOOP_DETECTION_DEFAULTS,
  LoopDetector,
  ReasoningLoopBreaker,
  ShortReasoningLoop,
  StreamLoopMonitor,
  TextRepetitionDetector,
  containment,
  countRepeatedText,
  grams,
  periodicTailSpan,
  repeatRatio,
  resolveLoopDetection,
  trailingCycle
};
