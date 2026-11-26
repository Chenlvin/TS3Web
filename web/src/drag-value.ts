/**
 * 使用一个浮动气泡展示当前拖动对象的数值，
 * 包括滑块或面板分隔线，由 App.vue 统一渲染，
 * 供各组件共用。
 */
import { ref } from "vue";

export interface DragValue {
  text: string;
  x: number;
  y: number;
}

export const dragValue = ref<DragValue | null>(null);

export function showDragValue(text: string, x: number, y: number): void {
  dragValue.value = { text, x, y };
}

export function hideDragValue(): void {
  dragValue.value = null;
}

/** 滑块的气泡文字，例如 120%。 */
export function percentText(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * 按浏览器滑块的尺寸将气泡定位到滑块上方，
 * 两端的中心位置各向内偏移半个滑块宽度。
 */
export function showSliderValue(input: HTMLInputElement, value: number): void {
  const rect = input.getBoundingClientRect();
  const min = Number(input.min || 0);
  const max = Number(input.max || 1);
  const ratio = max === min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)));
  const thumb = 16;
  const x = rect.left + thumb / 2 + ratio * Math.max(0, rect.width - thumb);
  showDragValue(percentText(value), x, rect.top - 6);
}

/**
 * 键盘和脚本修改也会触发滑块的 input 事件。
 * 仅在指针实际拖动时显示气泡，
 * 避免气泡弹出后一直不消失。
 */
let sliderDragging = false;

export function beginSliderDrag(input: HTMLInputElement): void {
  sliderDragging = true;
  showSliderValue(input, Number(input.value));
}

export function updateSliderValue(input: HTMLInputElement, value: number): void {
  if (sliderDragging) showSliderValue(input, value);
}

export function endSliderDrag(): void {
  sliderDragging = false;
  hideDragValue();
}
