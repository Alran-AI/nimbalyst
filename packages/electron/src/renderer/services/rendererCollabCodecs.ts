/**
 * The renderer's codec registry -- the authoritative one.
 *
 * The registry is process-local, so each process populates its own. The
 * renderer's is the complete one: it gets the in-repo codecs registered here
 * PLUS every marketplace codec an extension donates from `activate()` via
 * `context.services.collab.registerContentAdapter(...)`. That is what makes
 * the renderer a *codec host* the main process can delegate conversion to.
 *
 * The in-repo set is registered statically rather than waiting for the bundled
 * extensions to activate, so a headless caller (the pre-migration backup
 * sweep) sees the same coverage the main process has today regardless of which
 * editors the user has opened this session. Extension registrations layer on
 * top -- last registration wins, so an activated extension supersedes its
 * static twin.
 *
 * See `alran-local/plans/collab-conversion-off-main.md`.
 */
import { registerCollabContentAdapter } from '@alran/collab-adapters';
import { MarkdownCollabContentAdapter } from '@alran/runtime/collab-lexical';
import { canvasCollabCodec } from '@alran/runtime/canvas';
import { CalcSheetCollabContentAdapter } from '@alran/extension-calc-sheets/collab-adapter';
import { CsvCollabContentAdapter } from '@alran/extension-csv-spreadsheet/collab-adapter';
import { ExcalidrawCollabContentAdapter } from '@alran/excalidraw-extension/collab-adapter';
import { DataModelCollabContentAdapter } from '@alran/extension-datamodellm/collab-adapter';
import {
  MockupHtmlCollabContentAdapter,
  MockupProjectCollabContentAdapter,
} from '@alran/mockuplm/collab-adapters';

import { HtmlPageCollabContentAdapter } from '@alran/runtime/ui/htmlEmbed/htmlPageCodec';

import { CodeCollabContentAdapter } from '../utils/CodeCollabContentAdapter';

let registered = false;

export function registerBuiltinRendererCollabCodecs(): void {
  if (registered) return;
  registered = true;
  registerCollabContentAdapter(MarkdownCollabContentAdapter);
  registerCollabContentAdapter(canvasCollabCodec);
  registerCollabContentAdapter(CodeCollabContentAdapter);
  registerCollabContentAdapter(HtmlPageCollabContentAdapter);
  registerCollabContentAdapter(CalcSheetCollabContentAdapter);
  registerCollabContentAdapter(CsvCollabContentAdapter);
  registerCollabContentAdapter(ExcalidrawCollabContentAdapter);
  registerCollabContentAdapter(DataModelCollabContentAdapter);
  registerCollabContentAdapter(MockupHtmlCollabContentAdapter);
  // Compatibility reader for already-shared projects. MockupLM shipped project
  // sharing before new shares were disabled, so removing this codec would make
  // those rooms impossible to project back into their original file shape.
  registerCollabContentAdapter(MockupProjectCollabContentAdapter);
}
