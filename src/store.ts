import { create } from 'zustand';

export interface Widget {
  id: string;
  type: 'button' | 'slider' | 'input' | 'led' | 'label' | 'rect' | 'switch';
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  /** Текст над виджетом (кроме rect) */
  caption?: string;
  color: string;
  varName: string;
  varType: 'int' | 'float' | 'bool' | 'String' | 'none';
  tabId?: string;
}
export interface Tab {
  id: string;
  name: string;
}
interface EditorState {
  widgets: Widget[];
  selectedId: string | null;
  clipboard: Widget | null;
  canvasConfig: { width: number; height: number; color: string };
  espIp: string;
  isConnected: boolean;
  mode: 'edit' | 'live';
  tabs: Tab[];
  activeTabId: string;
  globalMessage: string;
  globalBeepMs: number;
  globalSoundEnabled: boolean;
  setWidgets: (widgets: Widget[]) => void;
  setEspIp: (ip: string) => void;
  setConnected: (status: boolean) => void;
  setMode: (mode: 'edit' | 'live') => void;
  addWidget: (type: 'button' | 'slider' | 'input' | 'led' | 'label' | 'rect' | 'switch') => void;
  updateWidget: (id: string, attrs: Partial<Widget>) => void;  updateCanvas: (attrs: Partial<{ width: number; height: number; color: string }>) => void;  removeWidget: (id: string) => void;
  copyWidget: (id: string) => void;
  pasteWidget: () => void;
  selectWidget: (id: string | null) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  addTab: () => void;
  setActiveTab: (id: string) => void;
  renameTab: (id: string, name: string) => void;
  setGlobalMessage: (msg: string) => void;
  setGlobalBeepMs: (ms: number) => void;
  setGlobalSoundEnabled: (v: boolean) => void;
}

export const useEditorStore = create<EditorState>((set) => ({
  widgets: JSON.parse(localStorage.getItem('widgets') || '[]'),
  selectedId: null,
  clipboard: null,
  canvasConfig: JSON.parse(localStorage.getItem('canvasConfig') || '{"width":320,"height":480,"color":"#ffffff"}'),
  espIp: localStorage.getItem('espIp') || '',
  isConnected: false,
  mode: 'edit',
  tabs: JSON.parse(localStorage.getItem('tabs') || '[{"id":"tab_1","name":"Tab 1"}]'),
  activeTabId: localStorage.getItem('activeTabId') || 'tab_1',
  globalMessage: '',
  globalBeepMs: Number(localStorage.getItem('globalBeepMs') || '400') || 400,
  globalSoundEnabled: true,
  setWidgets: (widgets) => {
    set({ widgets });
    localStorage.setItem('widgets', JSON.stringify(widgets));
  },
  setEspIp: (espIp) => {
    set({ espIp });
    localStorage.setItem('espIp', espIp);
  },
  setConnected: (isConnected) => set({ isConnected }),
  setMode: (mode) => set({ mode }),
  addWidget: (type) => set((state) => {
    const short: Record<string, string> = { button: 'btn', slider: 'sl', input: 'in', led: 'led', label: 'lbl', rect: 'r', switch: 'sw' };
    const prefix = short[type] ?? type;
    const id = `${prefix}_${Math.floor(Math.random() * 1000)}`;
    const currentTabId = state.activeTabId || 'tab_1';
    const newWidgets: Widget[] = [
      ...state.widgets,
      {
        id,
        type,
        x: 50,
        y: 50,
        width: type === 'slider' ? 200 : type === 'led' ? 30 : type === 'switch' ? 60 : 120,
        height: type === 'slider' ? 20 : type === 'led' ? 30 : type === 'switch' ? 30 : 40,
        text: type === 'button'
          ? 'Button'
          : type === 'input'
          ? 'Input...'
          : type === 'label'
          ? 'Label'
          : type === 'switch' || type === 'slider'
          ? '0'
          : undefined,
        caption: type === 'rect' ? undefined : '',
        color: type === 'input' ? '#ffffff' : type === 'led' ? '#ff0000' : type === 'label' ? 'transparent' : type === 'rect' ? '#cccccc' : type === 'switch' ? '#10b981' : '#3b82f6',
        varName: id,
        varType: type === 'button' || type === 'led' || type === 'switch' ? 'bool' : type === 'slider' ? 'int' : type === 'rect' ? 'none' : 'String',
        tabId: currentTabId,
      },
    ];    // Округляем все значения перед сохранением
    const sanitizedWidgets = newWidgets.map(w => ({
      ...w,
      x: Math.round(w.x),
      y: Math.round(w.y),
      width: Math.round(w.width),
      height: Math.round(w.height)
    }));
    localStorage.setItem('widgets', JSON.stringify(sanitizedWidgets));
    return { widgets: sanitizedWidgets };
  }),
  updateWidget: (id, attrs) => set((state) => {
    const newWidgets = state.widgets.map((w) => {
      if (w.id === id) {
        const updated = { ...w, ...attrs };
        return {
          ...updated,
          x: attrs.x !== undefined ? Math.round(updated.x) : updated.x,
          y: attrs.y !== undefined ? Math.round(updated.y) : updated.y,
          width: attrs.width !== undefined ? Math.round(updated.width) : updated.width,
          height: attrs.height !== undefined ? Math.round(updated.height) : updated.height,
        };
      }
      return w;
    });
    localStorage.setItem('widgets', JSON.stringify(newWidgets));
    return { widgets: newWidgets };
  }),
  updateCanvas: (attrs) => set((state) => {
    const newConfig = { ...state.canvasConfig, ...attrs };
    localStorage.setItem('canvasConfig', JSON.stringify(newConfig));
    return { canvasConfig: newConfig };
  }),
  removeWidget: (id) => set((state) => {
    const newWidgets = state.widgets.filter((w) => w.id !== id);
    localStorage.setItem('widgets', JSON.stringify(newWidgets));
    return {
      widgets: newWidgets,
      selectedId: state.selectedId === id ? null : state.selectedId,
    };
  }),
  copyWidget: (id) => set((state) => ({
    clipboard: state.widgets.find(w => w.id === id) || null
  })),
  pasteWidget: () => set((state) => {
    if (!state.clipboard) return state;
    const short: Record<string, string> = { button: 'btn', slider: 'sl', input: 'in', led: 'led', label: 'lbl', rect: 'r', switch: 'sw' };
    const prefix = short[state.clipboard.type] ?? state.clipboard.type;
    const newId = `${prefix}_${Math.floor(Math.random() * 1000)}`;
    const newWidget = {
      ...state.clipboard,
      id: newId,
      varName: newId,
      x: state.clipboard.x + 20,
      y: state.clipboard.y + 20,
    };
    const newWidgets = [...state.widgets, newWidget];
    localStorage.setItem('widgets', JSON.stringify(newWidgets));
    return {
      widgets: newWidgets,
      selectedId: newWidget.id,
    };
  }),
  selectWidget: (id) => set({ selectedId: id }),
  bringToFront: (id) => set((state) => {
    const widget = state.widgets.find(w => w.id === id);
    if (!widget) return state;
    const newWidgets = [...state.widgets.filter(w => w.id !== id), widget];
    localStorage.setItem('widgets', JSON.stringify(newWidgets));
    return { widgets: newWidgets };
  }),
  sendToBack: (id) => set((state) => {
    const widget = state.widgets.find(w => w.id === id);
    if (!widget) return state;
    const newWidgets = [widget, ...state.widgets.filter(w => w.id !== id)];
    localStorage.setItem('widgets', JSON.stringify(newWidgets));
    return { widgets: newWidgets };
  }),
  addTab: () => set((state) => {
    const nextIndex = state.tabs.length + 1;
    const newTabId = `tab_${nextIndex}`;
    const newTabs = [...state.tabs, { id: newTabId, name: `Tab ${nextIndex}` }];
    localStorage.setItem('tabs', JSON.stringify(newTabs));
    localStorage.setItem('activeTabId', newTabId);
    return {
      tabs: newTabs,
      activeTabId: newTabId,
      selectedId: null,
    };
  }),
  setActiveTab: (id) => set((state) => {
    if (!state.tabs.find(t => t.id === id)) return state;
    localStorage.setItem('activeTabId', id);
    return {
      activeTabId: id,
      selectedId: null,
    };
  }),
  renameTab: (id, name) => set((state) => {
    const trimmed = name.trim();
    if (!trimmed) return state;
    const newTabs = state.tabs.map(tab =>
      tab.id === id ? { ...tab, name: trimmed } : tab
    );
    localStorage.setItem('tabs', JSON.stringify(newTabs));
    return { tabs: newTabs };
  }),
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
