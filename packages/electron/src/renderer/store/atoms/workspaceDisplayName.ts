import { atom } from 'jotai';
import { atomFamily } from '../debug/atomFamilyRegistry';

/**
 * The name the window resolved for a project folder (`workspace:display-name`). A Platform project's folder is its
 * id (`proj_...`), so headers deeper in the tree read this instead of the folder name. Null until App resolves it.
 */
export const workspaceDisplayNameAtom = atomFamily((_workspacePath: string) => atom<string | null>(null));
