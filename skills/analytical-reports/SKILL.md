---
name: analytical-reports
description: Create, migrate, revise and publish evidence-based analytical reports in Charts Design.
---

# Analytical Reports

Schema, fence limits, and operations come from `charts://contract` and `charts://examples/academic-report`. Keep these domain judgments:

- **Argument order**: Lead with the main finding, introduce evidence in reading order, reference `[图](#fig-<id>)` before the `chart` fence, then explain what the comparison means.
- **Evidence discipline**: Authors, citations, and causal claims require direct supporting evidence. Distinguish percentage change from percentage-point difference.
- **Filter scope honesty**: Use `filtered-report` when readers need controls; authored Markdown numbers reflect a fixed scope, so state that scope explicitly beside filterable figures.
- **Revisions**: Preserve accepted Markdown, captions, notes, and stable component IDs outside the requested change; recompute affected prose and figures together on data refresh.
