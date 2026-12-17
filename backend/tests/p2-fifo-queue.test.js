import { describe, expect, it } from "vitest";
import { FIFOReservationQueue } from "../src/engines/dsa/fifo-reservation-queue.js";

function reservation(reservation_id, product_id, quantity) {
  return { reservation_id, product_id, quantity };
}

describe("P2 DSA Engine — FIFO Reservation Queue", () => {
  it("preserves per-product insertion order across independent product queues", () => {
    const queue = new FIFOReservationQueue();
    queue.enqueue(reservation(11, 1, 2));
    queue.enqueue(reservation(12, 1, 3));
    queue.enqueue(reservation(13, 2, 1));

    expect(queue.size).toBe(3);
    expect(queue.toArray(1).map((entry) => entry.reservation_id)).toEqual([11, 12]);
    expect(queue.toArray(2).map((entry) => entry.reservation_id)).toEqual([13]);
    expect(queue.peek(1).reservation_id).toBe(11);
    expect(queue.peek(2).reservation_id).toBe(13);
    expect(queue.getPosition(12)).toBe(2);
    expect(queue.getPosition(13)).toBe(1);
  });

  it("removes entries and rebalances remaining positions in FIFO order", () => {
    const queue = new FIFOReservationQueue();
    queue.enqueue(reservation(1, 7, 2));
    queue.enqueue(reservation(2, 7, 2));
    queue.enqueue(reservation(3, 7, 2));

    expect(queue.remove(2)).toBe(true);
    expect(queue.size).toBe(2);
    expect(queue.getPosition(1)).toBe(1);
    expect(queue.getPosition(2)).toBeNull();
    expect(queue.getPosition(3)).toBe(2);
    expect(queue.remove(99)).toBe(false);
  });

  it("pops the front entry and rebalances remaining items", () => {
    const queue = new FIFOReservationQueue();
    queue.enqueue(reservation(20, 4, 1));
    queue.enqueue(reservation(21, 4, 1));

    expect(queue.pop(4).reservation_id).toBe(20);
    expect(queue.getPosition(21)).toBe(1);
    expect(queue.pop(4).reservation_id).toBe(21);
    expect(queue.pop(4)).toBeNull();
    expect(queue.size).toBe(0);
  });

  it("handles empty queues safely for peek, pop, getPosition, remove, and toArray", () => {
    const queue = new FIFOReservationQueue();

    expect(queue.size).toBe(0);
    expect(queue.peek(1)).toBeNull();
    expect(queue.pop(1)).toBeNull();
    expect(queue.getPosition(1)).toBeNull();
    expect(queue.remove(1)).toBe(false);
    expect(queue.toArray()).toEqual([]);
    expect(queue.toArray(1)).toEqual([]);
  });

  it("rejects invalid IDs, quantities, and duplicate reservation IDs", () => {
    const queue = new FIFOReservationQueue();

    expect(() => queue.enqueue(reservation(0, 1, 1))).toThrow(/reservation_id/);
    expect(() => queue.enqueue(reservation(1, 0, 1))).toThrow(/product_id/);
    expect(() => queue.enqueue(reservation(1, 1, 0))).toThrow(/quantity/);
    expect(() => queue.peek(0)).toThrow(/product_id/);
    expect(() => queue.getPosition(-1)).toThrow(/reservation_id/);
    expect(() => queue.remove(1.5)).toThrow(/reservation_id/);

    queue.enqueue(reservation(50, 3, 2));
    expect(() => queue.enqueue(reservation(50, 3, 2))).toThrow(/already queued/);
  });
});
