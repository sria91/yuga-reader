const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;

/**
 * A file dropped on the window would make the webview navigate to it,
 * replacing the app. Books come from the library folder, so no screen accepts
 * drops: refuse them everywhere.
 */
export function refuseStrayFileDrops(target: Window = window) {
  const refuse = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    if (e.type === 'dragover' && e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  };
  target.addEventListener('dragover', refuse);
  target.addEventListener('drop', refuse);
}
