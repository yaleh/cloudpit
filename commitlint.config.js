export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    // The quay worker-driver lands a goal branch into develop with
    // `git merge --no-ff <branch> -m "merge: <branch> into develop (request <id>)"`
    // (goal-driver `runGoalMergeFanIn`). That is a mechanical, conventional-shaped
    // commit whose type is outside config-conventional's closed set, so without
    // this entry the commit-msg hook rejects the merge and the pending goal-merge
    // request deadlocks (gap-goal-branch-unmerged-goal-057).
    "type-enum": [
      2,
      "always",
      [
        "build",
        "chore",
        "ci",
        "docs",
        "feat",
        "fix",
        "merge",
        "perf",
        "refactor",
        "revert",
        "style",
        "test",
      ],
    ],
  },
};
