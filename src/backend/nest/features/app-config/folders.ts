import z from "zod";

/** Folders the user picked on a tab's setup card or in Settings (app DB, app_settings "folders"). */
export const FoldersSchema = z.object({
  rekordboxDir: z.string().trim().min(1).max(500).optional()
});
/** appData: the saved folders (Folders). */
export const FOLDERS_KEY = "folders";
export type Folders = z.infer<typeof FoldersSchema>;

let saved: Folders = {};

/**
 * The saved folders, read by the path resolvers (rekordbox-paths.ts).
 * Plain module state rather than DI: those resolvers are plain functions called
 * from many places, and outside the app (tests, tools) nothing is saved.
 */
export const savedFolders = (): Folders => saved;

export function setSavedFolders(folders: Folders): void {
  saved = folders;
}
