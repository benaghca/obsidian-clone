// main.ts imports this first, so the close's input guard is the first listener on window
// (S1208 RA review r8): the command registry's hotkeys and every view's handlers come after it.
import { installInputGuard } from "./editGate";

if (typeof window !== "undefined" && typeof window.addEventListener === "function") installInputGuard(window);
