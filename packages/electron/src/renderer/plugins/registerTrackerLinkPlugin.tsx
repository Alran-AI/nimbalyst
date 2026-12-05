/**
 * Register the tracker-reference node and its markdown transformer through the
 * shared reference-node registration, plus the renderer-only live chip and the
 * relationship index its preview card lists connections from.
 */

import {
  setTrackerReferenceLinksSource,
  setTrackerReferenceNodeRenderer,
  TrackerReferenceChip,
} from '@alran/runtime/plugins/TrackerLinkPlugin';
import { registerTrackerReferenceContributions } from '@alran/runtime/plugins/referenceNodeContributions';
import { store } from '@alran/runtime/store';
import { groupTrackerPageLinks } from '@alran/collab-client/trackers-ui/page';

import { activeWorkspacePathAtom } from '../store/atoms/openProjects';
import { desktopPageLinksSource } from '../components/TrackerMode/TrackerLinksSection';

export function registerTrackerLinkPlugin(): void {
  setTrackerReferenceNodeRenderer(TrackerReferenceChip);
  registerTrackerReferenceContributions();
  setTrackerReferenceLinksSource({
    linkGroupsFor: async (itemId, itemType) => {
      const workspacePath = store.get(activeWorkspacePathAtom);
      if (!workspacePath) return null;
      const links = await desktopPageLinksSource(workspacePath).linksFor(itemId);
      if (!links) return null;
      return groupTrackerPageLinks(links, itemType).map(group => ({
        label: group.label,
        items: group.pages.map(({ itemId: id, title, typeId }) => ({ itemId: id, title, typeId })),
      }));
    },
  });
}
