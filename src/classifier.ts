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

type Rule = {
  type: TaskType;
  keywords: string[];
  weight: number;
};

const RULES: Rule[] = [
  {
    type: "planning",
    keywords: [
      "design",
      "architecture",
      "architect",
      "plan",
      "approach",
      "strategy",
      "tradeoff",
      "trade-off",
      "how should i build",
      "how should we build",
      "what should we use",
      "which approach",
    ],
    weight: 3,
  },

  {
    type: "debugging",
    keywords: [
      "debug",
      "bug",
      "error",
      "exception",
      "crash",
      "failing",
      "failed",
      "not working",
      "doesn't work",
      "doesnt work",
      "broken",
      "stack trace",
      "nullpointerexception",
      "typeerror",
      "syntaxerror",
    ],
    weight: 3,
  },

  {
    type: "review",
    keywords: [
      "review",
      "review this",
      "review my code",
      "check my code",
      "analyze this code",
      "improve this code",
      "what is wrong with this code",
      "code quality",
      "best practices",
    ],
    weight: 3,
  },

  {
    type: "explanation",
    keywords: [
      "explain",
      "why",
      "what does this mean",
      "how does this work",
      "what is",
      "difference between",
      "help me understand",
      "can you explain",
    ],
    weight: 2,
  },

  {
    type: "implementation",
    keywords: [
      "implement",
      "build",
      "create",
      "write",
      "add",
      "develop",
      "code",
      "function",
      "feature",
      "endpoint",
      "class",
      "component",
    ],
    weight: 2,
  },
];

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
  const text = message.toLowerCase().trim();

  const scores: Record<TaskType, number> = {
    planning: 0,
    implementation: 0,
    debugging: 0,
    review: 0,
    explanation: 0,
  };

  // Calculate score for every task type.
  for (const rule of RULES) {
    for (const keyword of rule.keywords) {
      if (text.includes(keyword)) {
        scores[rule.type] += rule.weight;
      }
    }
  }

  // Sort task types by score.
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

  // Calculate confidence.
  const totalScore = Object.values(scores).reduce(
    (sum, score) => sum + score,
    0
  );

  const confidence = bestScore / totalScore;

  // Detect complexity.
  const complexity = detectComplexity(message);

  return {
    type: bestType,
    confidence: Number(confidence.toFixed(2)),
    complexity,
  };
}