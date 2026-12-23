# Using Parker

A guide to the workspace for people who browse and edit data. To embed Parker in an application, see the [integration guide](integration.md).

The startup card shows progress as Parker prepares the workspace and loads the catalog, columns and first page. Drag the divider to resize the sidebar or use its header to collapse it or enter full screen.

## Tables

**Tables** lists tables and views by schema. Use Ctrl/⌘ + K to focus search. The arrows beside the table name revisit recent tables. Switching tables keeps the sidebar in place and shows a loading indicator over a skeleton grid while columns and rows arrive.

The animation respects reduced motion preferences.

## Paging and refresh

Click the row range to edit **Limit** and **Offset**. Sorting or applying filters returns to the first page. **Refresh data** reloads the current page. **Refresh schema** in the sidebar reloads the catalog and columns and resets paging.

The table list and the columns of opened tables are reused, also after using the console, so refresh the schema after changing tables outside Parker. Save or discard inline edits before paging or refreshing.

## Filters, sorting and selection

**Data** opens filters above the grid. Select the column name to search columns by name and see their data types. Use the arrow keys and Enter to choose a column, or Escape to cancel. Add conditions with **Add filter** and choose **and** or **or** on each subsequent row.

SQL evaluates **and** before **or**. Press Enter in a value field or choose **Apply filters** to refresh the grid. Blank conditions are ignored. For enum columns, choose a declared value from the list.

With **in**, select multiple enum values using Ctrl or Cmd. Pattern operators such as **like** accept free text. Use **is empty** for an empty string, **is null** for SQL NULL, and comma-separated values for **in**. Use **Clear** to reset the panel and return to the first page.

Use the column picker to reorder or hide fields. Click column headers to build a multi-column sort. The header checkbox selects the current page. Select one row and choose **Edit** or **View** for the record form.

With one or more rows selected, **Copy rows** puts them on the clipboard as TSV, CSV or JSON, and **Download rows** saves them as CSV, JSON or XLSX, with the visible columns in their current order. TSV pastes into spreadsheets.

## Keyboard navigation

**Keyboard navigation** works in table data, query results and other data grids. The cells are one Tab stop. Tab into the grid or click a cell, then use these keys.

| Key                 | Action                                    |
| ------------------- | ----------------------------------------- |
| Arrow keys          | Move to the next cell                     |
| Home / End          | First or last cell in the row             |
| Ctrl/⌘ + Home / End | First or last cell on the loaded page     |
| Page Up / Page Down | Move up or down by about a screen of rows |
| Enter / F2          | Do what a double-click does               |

Movement stops at the edges of the loaded page; use **Next** and **Previous** to page. In table data, Enter opens the inline editor on an editable cell, and focus returns to the cell when the editor closes. On other table cells it opens the record form, unless changes are waiting to be saved.

Tab moves from the focused cell to its foreign key, edit and copy buttons and then out of the grid. Shift+Tab moves back to the checkbox of the row; press Space to select it.

## Inline editing

**Inline editing** starts with a double-click, or with the pencil shown while pointing at a cell, on a non-key, non-automatic cell in a writable table with a complete primary key. The editor matches the column type, with the same controls as the record form. Use Shift+Enter for a newline in multiline text, Enter in an input to stage and Escape to cancel the current edit. **Stage change** is available once the value differs.

Invalid values stay in the editor until corrected. Check NULL for SQL NULL or uncheck it and clear the text for an empty string. **Save changes** issues one independent UPDATE per changed row, using only changed fields. Failed rows stay marked for explicit correction or retry.

Verify uncertain outcomes before retrying. **Discard changes** drops pending edits only. Save or discard before navigating. Disconnecting or replacing the configuration clears drafts.

## Cell clipboard

**Cell clipboard** copies with the copy icon shown while pointing at a cell or focusing it with the keyboard. A short highlight confirms the copy. It also uses right-click Copy or Paste, or Ctrl/⌘+C and Ctrl/⌘+V on a focused table cell. Copy includes the full current draft or value (SQL NULL copies as literal `NULL`).

Paste stages plain text from the starting cell in visible column order. Tabs separate fields and line breaks separate rows. Empty fields stay empty strings. The entire rectangle must fit editable cells on the current page.

Review the drafts before saving or discarding. Clipboard access requires browser permission in a secure context.

## Add record

**Add record** opens a form with column types and primary keys. Typing selects **Value**. Choose **Skip** to omit a column and let the database apply its default, **Value** with an empty input for an empty string, or **NULL** for a database null. **Duplicate** starts with the selected row and skips its primary keys.

Ctrl/⌘ + Enter saves and Escape discards an unsent draft. If the database rejects a write, the form keeps your inputs for review.

## Field editors

**Field editors** are shared by Add record, Edit, Duplicate and inline editing. Pick an ENUM value, search a related table by key or name, or enter the key directly. They also support switches, dates, timestamps, exact numeric text, multiline text, JSON formatting, UUID generation and PostgreSQL arrays. Edit starts with every column set to Skip and writes only the values you enable.

See [field metadata and limits](integration.md#field-editors).

## Keys

In Redis and Valkey, the sidebar lists keys by prefix. A string is shown as text, and a hash, list, set, sorted set or stream as a grid of entries, one batch at a time. Use **Next batch** and **First batch** to page. A batch can be empty while more follow, and a hash or set can list an entry again in a later batch.

Open an entry with a double-click, or with Enter on a focused cell, to read its full values. Outside read-only mode you can change a hash value, a list element, a set member, or a sorted set member and its score, and press **Save**. Choose **Delete** and confirm to remove an entry. Stream entries cannot be edited, only deleted. Removing the last entry also removes the key, except for streams.

**Add entry** adds to the key on screen. Nothing is added if the key is gone, or if the hash field or the set or sorted set member already exists; the dialog then keeps what you typed. Use the entry itself to change it.

Nothing is written if the entry has changed or is gone since it was read, or if the new set or sorted set member already exists. For lists, a change in the length or in the neighboring elements also counts, since lists identify elements only by position. Saving again does not override the newer data: cancel and open the entry again. Lists of identical elements can still hide a shift when other clients remove and add the same number of elements.

Saving keeps the expiry of the key and, on servers that support it, of a hash field. Entries with binary data, and list elements next to them, can be read but not changed, because text cannot hold it. Entries whose line breaks the editor would alter can only be deleted.

## Structure

**Structure** shows precise column types, generated expressions, named constraints, indexes, incoming references and a DDL preview for PostgreSQL, MySQL and MariaDB tables. PostgreSQL also shows row security and policies. Schema edits still require a SQL preview and confirmation.

Where schema editing is allowed, **Alter table** can also change an existing column's type, **Nullable** and default, or drop the column. See the [visual schema editor](integration.md#visual-schema-editor) for what is preserved and refused.

**Alter table** also creates plain or unique indexes, adds primary key, unique, foreign key and check constraints, and drops indexes and constraints. A foreign key can take **On delete** and **On update** actions; with `CASCADE`, a later change of a referenced row also deletes or changes rows of this table. Dropping names what goes and asks for an acknowledgement. A table without a primary key can no longer be edited row by row.

## SQL console

**SQL console** keeps searchable snippets beside the editor and displays results below it. Run executes the selection or the full editor when nothing is selected. Run all submits the entire editor in one request. Hosts can return [ordered statement results](integration.md#multiple-console-results) for separate tabs with timings and errors.

**Parameters (JSON)** below the editor holds the placeholder values as an array in order, such as `[42, "active"]`. Leave it at `[]` for statements without placeholders. Use the placeholder syntax your host expects.

**History** in the toolbar lists up to 30 recent queries. Choosing one replaces the editor contents and resets the parameters to `[]`, without running it. **Font size** and **Keybindings** (Default, Vim or Emacs) are in the sidebar.

Explain prefixes the selected SQL or editor contents with `EXPLAIN`. Use a single statement for Explain.

## Settings and tools

**Settings** applies its switches when the menu closes. It controls row density, schema grouping and total row counts, which are off by default because counting can be slow on large tables. Table disk usage is off by default. Enabling it adds size calculations to catalog pages for base tables.

PostgreSQL includes indexes and TOAST for ordinary tables. MySQL and MariaDB report data plus index length, which can be approximate. A dash means unavailable, including when a restricted catalog read falls back to the plain list. Refresh the schema to update sizes.

**Tools** offers a JSON schema summary and a table SQL preview with indexes. Copy the SQL or open a fresh console draft without running it. Reset requires confirmation.
