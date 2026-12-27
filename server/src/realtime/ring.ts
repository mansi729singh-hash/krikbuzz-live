export interface RingEntry {
  seq: number;
  json: string;
}

export class RingBuffer {
  private readonly capacity: number;
  private readonly buffer: RingEntry[] = [];

  constructor(capacity = 1000) {
    this.capacity = capacity;
  }

  push(seq: number, json: string): void {
    if (this.buffer.length > 0 && seq <= this.buffer[this.buffer.length - 1].seq) {
      return;
    }
    this.buffer.push({ seq, json });
    if (this.buffer.length > this.capacity) {
      this.buffer.shift();
    }
  }

  oldestSeq(): number | null {
    return this.buffer.length > 0 ? this.buffer[0].seq : null;
  }

  latestSeq(): number | null {
    return this.buffer.length > 0 ? this.buffer[this.buffer.length - 1].seq : null;
  }

  getAfter(sinceSeq: number): RingEntry[] {
    if (this.buffer.length === 0) return [];
    const result: RingEntry[] = [];
    for (const entry of this.buffer) {
      if (entry.seq > sinceSeq) {
        result.push(entry);
      }
    }
    return result;
  }
}
