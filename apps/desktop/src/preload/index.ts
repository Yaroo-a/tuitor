// Minimal preload (ARCH-01 scaffold). The typed IPC bridge comes in CONTRACT-02 / SHELL-01.
import { contextBridge } from 'electron';

export interface TutorBridge {
  readonly platform: NodeJS.Platform;
}

const bridge: TutorBridge = {
  platform: process.platform,
};

contextBridge.exposeInMainWorld('tutor', bridge);
