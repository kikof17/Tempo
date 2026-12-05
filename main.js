const { app, BrowserWindow, dialog, ipcMain, net } = require("electron");
const { autoUpdater } = require("electron-updater");
const path = require("path");

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.disableDifferentialDownload = true;
autoUpdater.on("error", (error) => console.error("Erreur de mise à jour :", error));

let updateAvailable = false;
let updateDownloaded = false;
let updateDownloading = false;

function compareVersions(left, right) {
  const parse = (value) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value)?.slice(1).map(Number);
  const first = parse(left);
  const second = parse(right);
  if (!first || !second) return null;
  for (let index = 0; index < 3; index += 1) {
    if (first[index] !== second[index]) return first[index] > second[index] ? 1 : -1;
  }
  return 0;
}

ipcMain.handle("check-for-updates", async () => {
  try {
    updateAvailable = false;
    const response = await net.fetch("https://api.github.com/repos/kikof17/Tempo/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404) return { available: false, message: "Aucune version publiée sur GitHub pour le moment." };
    if (!response.ok) throw new Error(`GitHub: ${response.status}`);
    const release = await response.json();
    const comparison = compareVersions(release.tag_name, app.getVersion());
    if (comparison === null) return { available: false, message: "Version GitHub non reconnue. Vérifiez les releases du dépôt." };
    if (comparison > 0) {
      updateAvailable = true;
      return { available: true, message: `Version ${release.tag_name} disponible (installée : ${app.getVersion()}).` };
    }
    return { available: false, message: `Application à jour (version ${app.getVersion()}).` };
  } catch (error) {
    return { available: false, message: "Impossible de vérifier GitHub. Réessayez plus tard." };
  }
});

ipcMain.handle("download-update", async (event) => {
  if (!app.isPackaged) return { success: false, message: "La mise à jour est disponible uniquement dans l'application installée." };
  if (!updateAvailable || updateDownloading) return { success: false, message: "Recherchez une mise à jour avant de la télécharger." };
  updateDownloading = true;
  updateDownloaded = false;
  const reportProgress = (progress) => {
    if (!event.sender.isDestroyed()) event.sender.send("update-progress", Math.round(progress.percent));
  };
  autoUpdater.on("download-progress", reportProgress);
  try {
    const result = await autoUpdater.checkForUpdates();
    if (!result?.isUpdateAvailable) return { success: false, message: "Aucune mise à jour compatible disponible." };
    await autoUpdater.downloadUpdate();
    updateDownloaded = true;
    return { success: true, message: "Téléchargement terminé. La mise à jour est prête à être installée." };
  } catch (error) {
    console.error("Téléchargement de la mise à jour impossible :", error);
    return { success: false, message: "Téléchargement impossible. Vérifiez votre connexion ou réessayez plus tard." };
  } finally {
    autoUpdater.removeListener("download-progress", reportProgress);
    updateDownloading = false;
  }
});

ipcMain.handle("install-update", async (event) => {
  if (!updateDownloaded) return { success: false, message: "Téléchargez d'abord la mise à jour." };
  const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
    type: "question",
    buttons: ["Installer", "Plus tard"],
    defaultId: 0,
    cancelId: 1,
    title: "Installer la mise à jour",
    message: "L'application va se fermer pour installer la mise à jour.",
  });
  if (result.response !== 0) return { success: false, message: "Mise à jour prête à être installée." };
  autoUpdater.quitAndInstall(false, true);
  return { success: true, message: "Installation en cours..." };
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: "#f4f8f7",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  win.loadFile(path.join(__dirname, "index.html"));
}

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
