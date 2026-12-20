/* FluxDM — electron/testing/standIn.js
 * A stand-in for the parts of Electron the shell uses, for the tests (shell.test.js, main.test.js). It does nothing
 * but record what it is asked to do, and hands the callbacks the shell registers back to the test, which calls them
 * as Electron would. Not part of the app: nothing in electron/ requires it. */

function standIn({ lock = true, packaged = false, home = "/home/test" } = {}) {
  const seen = {
    calls: [],
    openDialogs: [],
    /* What the folder dialog answers; a test replaces it to choose, to cancel, to wait or to fail. */
    openDialog: async () => ({ canceled: true, filePaths: [] }),
    privileged: null,
    ipc: new Map(),
    appEvents: new Map(),
    errorBoxes: [],
    quits: 0,
    protocolHandler: null,
    permissionRequest: null,
    permissionCheck: null,
    applicationMenu: null,
  };
  const windows = [];

  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.url = null;
      this.listeners = new Map();
      this.openHandler = null;
      this.minimized = false;
      this.restored = 0;
      this.focused = 0;
      this.devToolsClosed = 0;
      this.webContents = {
        on: (name, listener) => this.listeners.set(name, listener),
        setWindowOpenHandler: (handler) => {
          this.openHandler = handler;
        },
        closeDevTools: () => {
          this.devToolsClosed += 1;
        },
      };
      seen.calls.push("window");
      windows.push(this);
    }
    static getAllWindows() {
      return windows;
    }
    static fromWebContents(contents) {
      return windows.find((win) => win.webContents === contents) || null;
    }
    loadURL(url) {
      this.url = url;
    }
    isMinimized() {
      return this.minimized;
    }
    restore() {
      this.restored += 1;
    }
    focus() {
      this.focused += 1;
    }
  }

  const electron = {
    app: {
      isPackaged: packaged,
      requestSingleInstanceLock: () => {
        seen.calls.push("lock");
        return lock;
      },
      quit: () => {
        seen.quits += 1;
      },
      on: (name, listener) => seen.appEvents.set(name, listener),
      getPath: (name) => {
        if (name !== "home") throw new Error(`the stand-in knows only the home folder, not "${name}"`);
        return home;
      },
      whenReady: () => {
        seen.calls.push("whenReady");
        return Promise.resolve();
      },
    },
    BrowserWindow,
    dialog: {
      showErrorBox: (title, text) => seen.errorBoxes.push({ title, text }),
      showOpenDialog: (...args) => {
        seen.openDialogs.push(args);
        return seen.openDialog(...args);
      },
    },
    ipcMain: { handle: (channel, handler) => seen.ipc.set(channel, handler) },
    Menu: {
      buildFromTemplate: (template) => ({ template }),
      setApplicationMenu: (menu) => {
        seen.calls.push("menu");
        seen.applicationMenu = menu;
      },
    },
    protocol: {
      registerSchemesAsPrivileged: (schemes) => {
        seen.calls.push("privileged");
        seen.privileged = schemes;
      },
    },
    session: {
      defaultSession: {
        protocol: { handle: (scheme, handler) => (seen.protocolHandler = { scheme, handler }) },
        setPermissionRequestHandler: (handler) => (seen.permissionRequest = handler),
        setPermissionCheckHandler: (handler) => (seen.permissionCheck = handler),
      },
    },
  };
  return { electron, seen, windows };
}

module.exports = { standIn };
