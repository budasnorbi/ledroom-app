/** The Python 3 command: on macOS and Linux `python` can be Python 2, or missing. */
export const PYTHON = process.platform === "win32" ? "python" : "python3";
