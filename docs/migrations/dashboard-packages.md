# Page packages

Each Page is a directory that the authoring and reader runtimes can open. MCP stores the business rows for the current local Page in its `data.duckdb`. The project SQLite database tracks revisions, checkpoints and annotations.

```text
<page-directory>/
├── publication.json
├── dashboard.json
├── datasets.json
├── data.duckdb
├── queries/
│   └── sources/
│       └── <source-id>.sql
└── collector/
    ├── collector.json
    └── scripts/
        └── <entry-script>
```

`publication.json` identifies the Page and its format version. `dashboard.json` stores the presentation. `datasets.json` defines the datasets and references the tables in the Page's DuckDB. `queries/` appears when the Page has saved source SQL. `collector/` contains any configured collection and the files it uses. Source aliases and credentials are set in the target runtime.

Publishing a full Dashboard creates a directory with an entry Page ID, a list of Page IDs and the complete directory of each Page under `pages/`. The service activates the group in one transaction. A subsequent refresh replaces that Page's active package. The other Pages continue to use their own data.

### Publish from a standard directory

Use the same project-relative `packagePath` with `workspace_preview` and `workspace_publish`. Pass `pageId` to share one Page. A whole Dashboard follows the membership and entry Page in its `publication.json`. Send the preview token with the publish call. A change to the selected package requires a new preview.

Omit `shareName` to use the default share. Pick a new name to create a separate reader link, and reuse the same name to update it. A local workspace accepts directory staging when available. The client uses its DuckDB upload when staging is unavailable.

### Author project

```text
<project>/
├── charts-project.json
├── dashboards/
│   ├── dashboards.sqlite3
│   └── <page-id>/
│       ├── packages/
│       │   └── current-r<revision>-<id>/  # Current Page package
│       └── checkpoints/
│           └── <revision>.json           # Checkpoint definition
└── publication/
    └── <page-id>/
        ├── publication.json
        └── <declared-source-files>
```

The authoring runtime keeps the current Page package. With unsaved changes, it also keeps the last saved package for preview until the next checkpoint. Git tracks author project history. The published Page uses its own package.

### Published workspace

```text
<workspace>/
├── .charts-publication
├── current.sqlite3
└── packages/
    ├── <package-id>/                    # Single Page package
    └── <dashboard-package-id>/
        ├── publication.json             # Entry and Page list
        └── pages/
            ├── <page-a>/                # Page package
            └── <page-b>/                # Page package
```

`current.sqlite3` tracks active packages, stable reader links, annotations and refresh schedules.

Publishing again activates the replacement and retires the superseded files. A Page that still has its own current reader link keeps a current package. The workspace removes unreferenced package directories when it starts.

## Check package compliance

```sh
charts-design-core check-dashboard-packages --project-root /path/to/project
charts-design-core check-dashboard-packages --path /path/to/workspace
```

The check reads the packages registered for current author revisions or active publications. It checks package paths, manifests, required files and DuckDB table definitions and row counts. For grouped publications it also checks the group manifest and entry Page. For a consistent result, use a workspace copy or run while there are no writes.

The command returns a JSON report with the Page ID, path, reason and repair guidance for each finding. It exits with a nonzero status if it finds an issue. Run the same check again after making repairs.

| Finding | Repair rule |
| --- | --- |
| Current Page has no registered package | Preview the migration for the environment. If the publication still embeds its data, first migrate query data. Apply the publication migration with the service stopped. |
| Package is missing files, contains extra paths or uses symlinks | Rebuild or restore the complete directory. Keep definitions and data in the required files. Declare each SQL and collector file in the manifest and match its executable permissions. |
| Package identity or group membership disagrees with the index or manifest | Restore the original Page ID and author revision. Register each group Page once and use a registered Page as the entry. Republish from the author project with the original share name to keep the reader links. |
| DuckDB tables, fields or row counts disagree with the dataset definitions | Rebuild the package from verified source data so the DuckDB file and dataset definitions are generated together. |

## Migrate a local historical project

Run the same commands for each project root. The first command reports every Page without writing a package. The second installs the current Page directories in that project. Use the `packageDirectory` in the receipt, relative to the project.

```sh
charts-design-core migrate-dashboard-packages --project-root /path/to/project
charts-design-core migrate-dashboard-packages --project-root /path/to/project --apply
charts-design-core verify-dashboard-package --path /path/to/page-directory
```

The migration keeps the existing Page IDs and creates packages for the current Pages. Running it again reports the Pages already migrated. For projects with legacy SQLite data references, it reads the saved rows and writes them to DuckDB.

If some version data is missing, add `--available-only` to migrate the current Pages with available data. The receipt lists the current Pages and their unresolved versions.

Run [pages.sh](pages.sh) from the source checkout to use the built native runtime.

```sh
docs/migrations/pages.sh preview /path/to/project
docs/migrations/pages.sh apply /path/to/project
docs/migrations/pages.sh available /path/to/project
docs/migrations/pages.sh redesign /path/to/project --output redesign.md
```

## Migrate a published workspace

The preview lists all active Pages. Run the apply command against an offline workroom or a verified workspace copy. The existing reader URLs, annotations and access settings are kept in the workspace index.

```sh
charts-design-core migrate-publication-packages --path /path/to/workspace
charts-design-core migrate-publication-packages --path /path/to/workspace --apply
```

For older publications with embedded data, run `charts-design-core migrate-query-data publication /path/to/workspace` before applying the Page package migration.

## Open a copy

Copy a Page directory or the complete Dashboard directory and serve it from its new location. The command prints the local reader URL. A Page with live queries still needs its configured data source.

```sh
charts-design-core serve-dashboard-package --path /path/to/copied-directory --port 0
```

## Prepare a redesign

This command writes a prompt containing the project audit. It can write to standard output or create a new file with `--output`.

```sh
charts-design-core redesign-dashboard-project --project-root /path/to/project --output redesign.md
```

The [prompt template](redesign-dashboard-project-prompt.md) covers inventory, migration, design fidelity and verification.
