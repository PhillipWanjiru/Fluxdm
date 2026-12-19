/* Shared by the tests: what the daemon sends. Not a test file itself. */

/* One Download as GET /api/downloads returns it (model/Download.java). */
export const daemonDownload = (over = {}) => ({
  id: 1,
  url: "https://example.com/files/ubuntu-24.04.iso",
  filePath: "/home/user/Downloads/ubuntu-24.04.iso",
  totalSize: 1000,
  downloaded: 250,
  segments: 8,
  status: 1,
  priority: 5,
  checksum: null,
  checksumType: 0,
  errorMessage: null,
  bandwidthLimit: 0,
  speedBps: 100,
  ...over,
});

/* One download in each state, as the REST list would carry them. */
export const daemonList = () => [
  daemonDownload({ id: 1, status: 1, filePath: "/d/a.iso", url: "https://example.com/a.iso" }),
  daemonDownload({ id: 2, status: 2, filePath: "/d/b.zip", url: "https://example.com/b.zip", speedBps: 0 }),
  daemonDownload({ id: 3, status: 0, filePath: "/d/c.mp4", url: "https://example.com/c.mp4", downloaded: 0, speedBps: 0 }),
  daemonDownload({ id: 4, status: 3, filePath: "/d/d.pdf", url: "https://example.com/d.pdf", downloaded: 1000, speedBps: 0 }),
  daemonDownload({
    id: 5, status: 4, filePath: "/d/e.bin", url: "https://example.com/e.bin", speedBps: 0,
    errorMessage: "connection reset by peer",
  }),
];

/* One category as GET /api/categories returns it (api/CategoryController). */
export const daemonCategory = (over = {}) => ({ id: 1, name: "Video", savePath: "~/Videos", extensions: [".mp4", ".mkv"], ...over });

/* The six that a first start makes (service/CategoryService.DEFAULTS), with fewer extensions each. Of the downloads
 * in daemonList, a.iso is Software's, b.zip Compressed's, c.mp4 Video's, d.pdf Documents' and e.bin General's, which
 * takes what fits no other; Audio has none. */
export const daemonCategories = () => [
  daemonCategory({ id: 1, name: "Video", savePath: "~/Videos", extensions: [".mp4", ".mkv", ".webm"] }),
  daemonCategory({ id: 2, name: "Audio", savePath: "~/Music", extensions: [".mp3", ".flac"] }),
  daemonCategory({ id: 3, name: "Documents", savePath: "~/Documents", extensions: [".pdf", ".txt"] }),
  daemonCategory({ id: 4, name: "Compressed", savePath: null, extensions: [".zip", ".gz", ".tar.gz"] }),
  daemonCategory({ id: 5, name: "Software", savePath: null, extensions: [".iso", ".deb"] }),
  daemonCategory({ id: 6, name: "General", savePath: null, extensions: [] }),
];
