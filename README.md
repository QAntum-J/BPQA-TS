# BPQA BPMN Parser

This project combines an AI coding agent with a local TypeScript BPMN parser. The agent interprets the process and proposes task names or task types. The script applies those decisions, updates IDs and references, checks communication between pools, validates the resulting BPMN, and writes the normalized file.

The parser does not call an AI service. It can run without an API key; AI assistance is optional and is used to prepare `decisions.json`.

## Requirements

- Node.js 22.18 or later
- npm

Install dependencies and run the automated checks:

```sh
npm ci
npm test
```

## Agent workflow

### Run in GitHub Actions

The **Analyze BPMN** workflow runs the linter and then the Business-System-Analyst
using GitHub Copilot CLI. To use it:

1. Commit a folder containing exactly one `.bpmn` file and at least one `.md` or
   `.txt` business document. Files must be directly inside the folder.
2. Add an Actions secret named `COPILOT_TOKEN` containing a fine-grained personal
   access token with the **Copilot Requests** permission. The token owner needs
   access to Copilot CLI.
3. In **Actions > Analyze BPMN > Run workflow**, select the branch and enter the
   repository-relative folder path, for example
   `input/business_analysis/eu-domestic-payment`.
4. Download the `bpmn-analysis` artifact from the completed run. It contains the
   normalized model, linter decisions, and HTML and JSON reports. Warnings are
   in the job log. Earlier stage snapshots (`bpmn-analysis-prepared`,
   `bpmn-analysis-linter`, and `bpmn-analysis-normalized`) are also available,
   including when a later stage fails. A failed stage may produce a partial
   snapshot; GitHub may not upload it if the job is terminated or times out.

The workflow does not modify the committed input. It checks that both reports
exist and that the JSON parses; it does not independently validate the report
against the schema or verify its BPMN references. Review the reports and warnings
before use. Copilot processes the selected files, and workflow logs and artifacts
may contain their content; use only data approved for this processing and access.
Runs consume Copilot usage.

For local use, give your coding agent access to the repository, terminal, input BPMN, and any relevant business documentation. The repository includes agent profiles in `.github/agents/`; alternatively, use the prompt below with an agent that can inspect and edit workspace files and run terminal commands.

```mermaid
flowchart LR
    A[Input BPMN and business context] --> B[Agent runs extract]
    B --> C[Script creates source, element index, and decisions]
    C --> D[Agent reviews elements and existing decisions]
    D --> E[Agent edits decisions.json only]
    E --> F[Agent runs apply]
    F --> G[Script validates and normalizes BPMN]
    G --> H[normalized.bpmn and warnings]
```

### Example prompt

Replace the input paths with your own:

> Process `examples/payment.bpmn` using the business rules in `<path-to-business-requirements>` if provided. Run `npm run extract -- examples/payment.bpmn` and use the output directory printed by the command. Read `source.bpmn`, `elements.json`, and any existing `decisions.json`. Update `decisions.json` with concise, meaningful names for BPMN tasks and a `taskType` only where a generic task's behavior is clear. Preserve existing valid decisions and IDs; use IDs from `elements.json`. Do not invent business rules or edit the source BPMN, element index, or normalized output directly. Then run `npm run apply -- <output-directory>`. Report the output path, decisions made, and any warnings or uncertain classifications.

For a repeatable local demonstration that uses the example decisions without an AI agent:

```sh
npm run demo
```

The result is written to `output/demo/normalized.bpmn`.

## Script responsibilities

The local script:

- Copies the source BPMN and creates `elements.json` with an element snapshot and source fingerprint.
- Creates `decisions.json` as an empty array if no decision file exists; it does not overwrite existing decisions.
- Validates decision IDs, allowed fields, names, and task types.
- Applies task naming and classification decisions. When no `taskType` is supplied, it uses local naming heuristics and warns when classification is uncertain.
- Generates stable, readable IDs, resolves standard BPMN and diagram references, and warns about references in opaque extensions or expressions that may need review.
- Converts unambiguous cross-pool sequence flows into message flows and handles eligible backend message-start entries.
- Validates the resulting BPMN and writes `normalized.bpmn` atomically. A failed run preserves the previous successful output.

## AI agent responsibilities

The agent:

- Interprets task meaning using the BPMN and any supplied business context.
- Proposes concise task labels and classifies generic tasks only when the model provides enough evidence.
- Uses existing element IDs and preserves valid prior decisions.
- Writes decisions to `decisions.json`, runs `apply`, and reports warnings or ambiguity for human review.

The agent should not guess missing business rules, silently resolve ambiguous behavior, edit `source.bpmn` or `elements.json`, or claim that the script verifies business correctness. Review the generated BPMN and warnings before using it operationally.

## Commands

```sh
npm run extract -- path/to/process.bpmn [--out output/process]
npm run apply -- output/process
npm run parse -- path/to/process.bpmn [--out output/process]
npm run demo -- [--out output/demo]
npm test
```

- `extract` creates or reuses a working directory and prints its path. It does not normalize the BPMN.
- `apply` reads the saved source, index, and decisions, then writes the normalized BPMN.
- `parse` runs extraction followed by application.
- `demo` runs the example using `examples/decisions.json`.

When `--out` is omitted, the default directory is `output/<input-file-name-without-extension>`. If a different source already occupies that directory, extraction chooses a directory with a source-hash suffix. Use the path printed by `extract` for the corresponding `apply`.

## Working directory files

| File | Purpose |
| --- | --- |
| `source.bpmn` | Copy of the input model used for repeatable processing. |
| `elements.json` | Element snapshot and source fingerprint. The script checks it against `source.bpmn` before applying decisions. |
| `decisions.json` | Editable AI or human decisions. Existing edits are preserved during extraction. |
| `normalized.bpmn` | Most recent successfully normalized model. |

The `output/` directory is local working data and is ignored by Git by default.

### Decision format

Each decision must reference an ID in `elements.json` and provide a name, task type, or both. Task types are `userTask`, `serviceTask`, `scriptTask`, `manualTask`, `businessRuleTask`, `sendTask`, and `receiveTask`. A `taskType` can be specified for a generic `task`.

```json
[
  { "id": "Activity_1", "name": "Enter payment details", "taskType": "userTask" },
  { "id": "Activity_2", "name": "Submit payment request", "taskType": "serviceTask" },
  { "id": "Activity_3", "name": "Validate payment data", "taskType": "scriptTask" }
]
```

Unknown or duplicate IDs, unsupported fields, invalid names, and incompatible task types are rejected.

## Reprocessing and limitations

- To apply updated decisions, edit `decisions.json` and rerun `npm run apply -- output/process`.
- To process both steps locally, use `npm run parse -- path/to/process.bpmn`.
- To process a changed source under a separate directory, pass a new `--out` path to `extract` or `parse`.
- IDs and references are normalized locally; there is no global ID registry.
- Task classification heuristics use selected English phrases. Review warnings and uncertain outcomes.
- The script checks BPMN structure, not business correctness, runtime behavior, external integrations, or full deployment configuration.
