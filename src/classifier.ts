export type TaskType =
  | "planning"
  | "implementation"
  | "debugging"
  | "review"
  | "explanation";

export type Complexity = "simple" | "medium" | "hard";

export type ClassificationResult = {
  type: TaskType;
  complexity: Complexity;
  confidence: number;
};

/**
 * A single intent signal. Terms are matched as whole words (word-boundary
 * aware) and phrases as word-bounded substrings. A signal contributes its
 * weight at most once per message, so morphological variants of the same word
 * ("implement", "implements", "implementation") never double-count.
 *
 * Weights encode specificity: rare, intent-defining words ("design", "debug",
 * "review", "explain") weigh more than generic artifact words ("code", "add",
 * "function"), which appear in many intents and should not dominate.
 */
type Signal = {
  type: TaskType;
  weight: number;
  /** The first primary signal in a message is treated as the lead intent. */
  primary?: boolean;
  /** Whole-word forms that trigger the signal. */
  terms?: string[];
  /** Multi-word phrases that trigger the signal (word-bounded). */
  phrases?: string[];
};

const SIGNALS: Signal[] = [
  // --- Planning ---
  {
    type: "planning",
    weight: 3,
    primary: true,
    terms: ["design", "designs", "designed", "designing"],
  },
  {
    type: "planning",
    weight: 3,
    terms: ["architect", "architecture", "architectures", "architectural"],
  },
  {
    type: "planning",
    weight: 3,
    primary: true,
    terms: ["plan", "plans", "planned", "planning", "planner"],
  },
  {
    type: "planning",
    weight: 3,
    terms: ["approach", "approaches"],
  },
  {
    type: "planning",
    weight: 3,
    terms: ["strategy", "strategies", "strategic"],
  },
  {
    type: "planning",
    weight: 3,
    terms: ["tradeoff", "tradeoffs", "trade-off", "trade-offs"],
    phrases: ["trade off"],
  },
  {
    type: "planning",
    weight: 3,
    primary: true,
    phrases: [
      "how should i build",
      "how should we build",
      "what should we use",
    ],
  },

  // --- Implementation (action verbs are primary; artifacts are generic) ---
  {
    type: "implementation",
    weight: 2,
    primary: true,
    terms: [
      "implement",
      "implements",
      "implemented",
      "implementing",
      "implementation",
      "implementations",
    ],
  },
  {
    type: "implementation",
    weight: 2,
    primary: true,
    terms: ["build", "builds", "built", "building", "builder"],
  },
  {
    type: "implementation",
    weight: 2,
    primary: true,
    terms: ["create", "creates", "created", "creating", "creation"],
  },
  {
    type: "implementation",
    weight: 2,
    primary: true,
    terms: ["develop", "develops", "developed", "developing", "developer"],
  },
  {
    type: "implementation",
    weight: 2,
    primary: true,
    terms: ["write", "writes", "wrote", "written", "writing"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["code", "codes", "coding", "coded", "coder"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["function", "functions"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["add", "adds", "added", "adding"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["feature", "features"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["endpoint", "endpoints"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["class", "classes"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["component", "components"],
  },
  {
    type: "implementation",
    weight: 1,
    terms: ["system", "systems"],
  },

  // --- Debugging ---
  {
    type: "debugging",
    weight: 3,
    primary: true,
    terms: ["debug", "debugs", "debugging", "debugged", "debugger"],
  },
  {
    type: "debugging",
    weight: 3,
    terms: ["bug", "bugs"],
  },
  {
    type: "debugging",
    weight: 3,
    terms: ["error", "errors"],
  },
  {
    type: "debugging",
    weight: 3,
    terms: [
      "exception",
      "exceptions",
      "nullpointerexception",
      "typeerror",
      "syntaxerror",
    ],
  },
  {
    type: "debugging",
    weight: 3,
    terms: ["crash", "crashes", "crashed", "crashing"],
  },
  {
    type: "debugging",
    weight: 3,
    terms: ["fail", "fails", "failed", "failing", "failure", "failures"],
  },
  {
    type: "debugging",
    weight: 3,
    primary: true,
    terms: ["fix", "fixes", "fixed", "fixing"],
  },
  {
    type: "debugging",
    weight: 2,
    terms: ["issue", "issues"],
  },
  {
    type: "debugging",
    weight: 2,
    terms: ["slow", "slower", "slowest"],
  },
  {
    type: "debugging",
    weight: 1,
    terms: ["performance"],
  },
  {
    type: "debugging",
    weight: 3,
    terms: ["broken", "break", "breaks", "breaking", "broke"],
    phrases: [
      "not working",
      "doesn't work",
      "doesnt work",
      "stack trace",
    ],
  },

  // --- Review ---
  {
    type: "review",
    weight: 3,
    primary: true,
    terms: ["review", "reviews", "reviewed", "reviewing", "reviewer"],
  },
  {
    type: "review",
    weight: 3,
    phrases: [
      "check my code",
      "analyze this code",
      "improve this code",
      "what is wrong with this code",
      "code quality",
      "best practices",
    ],
  },

  // --- Explanation ---
  {
    type: "explanation",
    weight: 2,
    primary: true,
    terms: ["explain", "explains", "explained", "explaining", "explanation"],
    phrases: ["can you explain", "help me understand"],
  },
  {
    type: "explanation",
    weight: 2,
    terms: ["why"],
    phrases: [
      "what is",
      "what does this mean",
      "how does this work",
      "difference between",
    ],
  },
  {
    type: "explanation",
    weight: 2,
    terms: ["understand"],
  },
  {
    type: "explanation",
    weight: 2,
    phrases: ["what does", "how does", "why does"],
  },
];

/** The lead-intent signal's weight is multiplied by this before scoring. */
const PRIMARY_BOOST = 1.5;

/**
 * Minimum combined signal weight needed before margin confidence is trusted.
 * Below this, a lone generic word ("Add a feature", "code has an issue") is
 * discounted instead of claiming certainty just because no other category
 * matched.
 */
const EVIDENCE_FLOOR = 6;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Find the first word-boundary-aware occurrence of `pattern` in `text`.
 * Returns the character index, or -1 when there is no match.
 */
function indexOfMatch(text: string, pattern: string): number {
  const escaped = escapeRegex(pattern);
  const match = text.match(new RegExp(`\\b${escaped}\\b`));
  return match && match.index !== undefined ? match.index : -1;
}

/**
 * Detect how difficult the requested task is.
 */
function detectComplexity(message: string): Complexity {
  const text = message.toLowerCase();

  const hardSignals = [
    "architecture",
    "distributed system",
    "multi-agent",
    "microservices",
    "scalable",
    "concurrency",
    "race condition",
    "performance optimization",
    "optimize",
    "migration",
    "refactor entire",
    "production",
    "security architecture",
    "design system",
    "rag architecture",
    "agent architecture",
  ];

  const mediumSignals = [
    "implement",
    "debug",
    "refactor",
    "integrate",
    "api",
    "database",
    "authentication",
    "testing",
    "cache",
    "async",
    "docker",
  ];

  const simpleSignals = [
    "rename",
    "comment",
    "format",
    "typo",
    "explain",
    "what does",
    "what is",
    "add logging",
  ];

  // Check hardest signals first.
  if (hardSignals.some((signal) => text.includes(signal))) {
    return "hard";
  }

  if (mediumSignals.some((signal) => text.includes(signal))) {
    return "medium";
  }

  if (simpleSignals.some((signal) => text.includes(signal))) {
    return "simple";
  }

  // Unknown tasks default to medium.
  return "medium";
}

/**
 * Classify a user request.
 */
export function classifyTask(message: string): ClassificationResult {
  const text = message
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .trim();

  const scores: Record<TaskType, number> = {
    planning: 0,
    implementation: 0,
    debugging: 0,
    review: 0,
    explanation: 0,
  };

  type Match = {
    type: TaskType;
    weight: number;
    primary: boolean;
    index: number;
  };

  const matches: Match[] = [];

  // Each signal contributes at most once, even when several of its variants
  // appear ("implement", "implements", "implementation").
  for (const signal of SIGNALS) {
    let index = -1;
    for (const term of signal.terms ?? []) {
      const found = indexOfMatch(text, term);
      if (found >= 0 && (index < 0 || found < index)) {
        index = found;
      }
    }
    for (const phrase of signal.phrases ?? []) {
      const found = indexOfMatch(text, phrase);
      if (found >= 0 && (index < 0 || found < index)) {
        index = found;
      }
    }
    if (index >= 0) {
      matches.push({
        type: signal.type,
        weight: signal.weight,
        primary: signal.primary === true,
        index,
      });
    }
  }

  matches.sort((a, b) => a.index - b.index);

  // The first primary signal carries the lead intent and is boosted, so a
  // mixed request ("Design a system that implements X and explain it") is
  // classified by its main verb instead of being diluted into a coin flip
  // between the imperative and its supporting verbs.
  let boosted = false;
  for (const match of matches) {
    if (!boosted && match.primary) {
      scores[match.type] += match.weight * PRIMARY_BOOST;
      boosted = true;
    } else {
      scores[match.type] += match.weight;
    }
  }

  // Sort task types by score. Ties are broken deterministically by the stable
  // insertion order of the scores object below: planning, implementation,
  // debugging, review, explanation.
  const sorted = (
    Object.entries(scores) as [TaskType, number][]
  ).sort((a, b) => b[1] - a[1]);

  const [bestType, bestScore] = sorted[0];

  // Nothing matched.
  if (bestScore === 0) {
    return {
      type: "implementation",
      confidence: 0,
      complexity: "medium",
    };
  }

  const secondScore = sorted[1][1];

  // Margin/dominance confidence: 1.0 when a single category scores, 0.0 when
  // the top categories tie. A clear winner is never diluted by noise from
  // unrelated categories the way bestScore / totalScore was.
  const margin =
    secondScore <= 0 ? 1 : (bestScore - secondScore) / bestScore;

  // Evidence floor: thin evidence (a single weak word) cannot claim 1.0 even
  // when no other category competes.
  const totalWeight = Object.values(scores).reduce(
    (sum, score) => sum + score,
    0
  );
  const evidence = Math.min(1, totalWeight / EVIDENCE_FLOOR);

  const confidence = margin * evidence;

  // Detect complexity.
  const complexity = detectComplexity(message);

  return {
    type: bestType,
    confidence: Number(confidence.toFixed(2)),
    complexity,
  };
}