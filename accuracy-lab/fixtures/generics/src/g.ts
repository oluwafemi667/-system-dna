export function identity<T>(x: T): T {
  return x;
}

export class Box<T> {
  constructor(private v: T) {}
  get(): T {
    return this.v;
  }
}
