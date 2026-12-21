export class Listeners<T> {
  private readonly listeners = new Set<(value: T) => void>();
  add(listener: (value: T) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  emit(value: T) {
    for (const listener of this.listeners) listener(value);
  }
  clear() {
    this.listeners.clear();
  }
  get size() {
    return this.listeners.size;
  }
}
