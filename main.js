const { app, BrowserWindow, ipcMain, net, shell } = require("electron");
const path = require("path");

const RELEASES_URL = "https://github.com/kikof17/Tempo/releases/latest";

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
    const response = await net.fetch("https://api.github.com/repos/kikof17/Tempo/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404) return { available: false, message: "Aucune version publiée sur GitHub pour le moment." };
    if (!response.ok) throw new Error(`GitHub: ${response.status}`);
    const release = await response.json();
    const comparison = compareVersions(release.tag_name, app.getVersion());
    if (comparison === null) return { available: false, message: "Version GitHub non reconnue. Vérifiez les releases du dépôt." };
    if (comparison > 0) return { available: true, message: `Version ${release.tag_name} disponible (installée : ${app.getVersion()}).` };
    return { available: false, message: `Application à jour (version ${app.getVersion()}).` };
  } catch (error) {
    return { available: false, message: "Impossible de vérifier GitHub. Réessayez plus tard." };
  }
});

ipcMain.handle("open-release-page", () => shell.openExternal(RELEASES_URL));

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
