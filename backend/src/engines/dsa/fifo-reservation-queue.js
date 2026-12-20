function validatePositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${name} must be a positive integer`);
  }
}

function validateReservation(reservation) {
  if (!reservation || typeof reservation !== "object") {
    throw new TypeError("reservation_id must be a positive integer");
  }
  validatePositiveInteger(reservation.reservation_id, "reservation_id");
  validatePositiveInteger(reservation.product_id, "product_id");
  validatePositiveInteger(reservation.quantity, "quantity");
}

export class FIFOReservationQueue {
  constructor() {
    this.entries = new Map();
    this.positions = new Map();
  }

  get size() {
    return this.entries.size;
  }

  enqueue(reservation) {
    validateReservation(reservation);

    if (this.entries.has(reservation.reservation_id)) {
      throw new Error("reservation is already queued");
    }

    const position = this.nextPosition(reservation.product_id);
    const entry = {
      ...reservation,
      queue_position: position,
    };

    this.entries.set(reservation.reservation_id, entry);
    this.positions.set(reservation.reservation_id, {
      productId: reservation.product_id,
      position,
    });
    return { ...entry };
  }

  nextPosition(productId) {
    validatePositiveInteger(productId, "product_id");
    let next = 1;

    for (const entry of this.entries.values()) {
      if (entry.product_id === productId) {
        next = Math.max(next, entry.queue_position + 1);
      }
    }

    return next;
  }

  remove(reservationId) {
    validatePositiveInteger(reservationId, "reservation_id");
    const location = this.positions.get(reservationId);
    if (!location) {
      return false;
    }

    this.entries.delete(reservationId);
    this.positions.delete(reservationId);
    this.rebalance(location.productId);
    return true;
  }

  rebalance(productId) {
    const entries = [...this.entries.values()]
      .filter((entry) => entry.product_id === productId)
      .sort(
        (left, right) =>
          left.queue_position - right.queue_position ||
          left.reservation_id - right.reservation_id
      );

    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      entry.queue_position = index + 1;
      this.positions.set(entry.reservation_id, {
        productId,
        position: index + 1,
      });
    }
  }

  getPosition(reservationId) {
    validatePositiveInteger(reservationId, "reservation_id");
    const location = this.positions.get(reservationId);
    return location ? location.position : null;
  }

  peek(productId) {
    validatePositiveInteger(productId, "product_id");
    let next = null;

    for (const entry of this.entries.values()) {
      if (
        entry.product_id === productId &&
        (!next || entry.queue_position < next.queue_position)
      ) {
        next = entry;
      }
    }

    return next ? { ...next } : null;
  }

  pop(productId) {
    const entry = this.peek(productId);
    return entry && this.remove(entry.reservation_id) ? entry : null;
  }

  toArray(productId) {
    if (productId !== undefined) {
      validatePositiveInteger(productId, "product_id");
    }

    return [...this.entries.values()]
      .filter((entry) => productId === undefined || entry.product_id === productId)
      .sort(
        (left, right) =>
          left.product_id - right.product_id ||
          left.queue_position - right.queue_position ||
          left.reservation_id - right.reservation_id
      )
      .map((entry) => ({ ...entry }));
  }
}
