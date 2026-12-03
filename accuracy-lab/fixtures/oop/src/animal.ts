export class Animal {
  speak(): string {
    return "...";
  }
}

export class Dog extends Animal {
  fetch(): string {
    return this.speak();
  }
}

export interface Speaker {
  speak(): string;
}

export class Cat implements Speaker {
  speak(): string {
    return "meow";
  }
}

export function talk(s: Speaker): string {
  return s.speak();
}
