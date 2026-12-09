import { create } from 'zustand';
import { Panel } from './crab';

interface EditorState {
  /** Текущая панель CrabDashbord (копия из редактора, нужна для генерации кода). */
  panel: Panel | null;
  espIp: string;
  isConnected: boolean;
  globalMessage: string;
  globalBeepMs: number;
  globalSoundEnabled: boolean;
  setPanel: (panel: Panel | null) => void;
  setEspIp: (ip: string) => void;
  setConnected: (status: boolean) => void;
  setGlobalMessage: (msg: string) => void;
  setGlobalBeepMs: (ms: number) => void;
  setGlobalSoundEnabled: (v: boolean) => void;
}

export const useEditorStore = create<EditorState>((set) => ({
  panel: null,
  espIp: localStorage.getItem('espIp') || '',
  isConnected: false,
  globalMessage: '',
  globalBeepMs: Number(localStorage.getItem('globalBeepMs') || '400') || 400,
  globalSoundEnabled: true,
  setPanel: (panel) => set({ panel }),
  setEspIp: (espIp) => {
    set({ espIp });
    localStorage.setItem('espIp', espIp);
  },
  setConnected: (isConnected) => set({ isConnected }),
  setGlobalMessage: (msg) => set(() => ({
    globalMessage: msg,
  })),
  setGlobalBeepMs: (ms) => set(() => {
    const clamped = Math.max(0, Math.min(60000, Math.round(ms)));
    localStorage.setItem('globalBeepMs', String(clamped));
    return { globalBeepMs: clamped };
  }),
  setGlobalSoundEnabled: (v) => set({ globalSoundEnabled: v }),
}));
