function validateThreshold(threshold) {
  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    throw new TypeError("low-stock threshold must be a non-negative integer");
  }
}

function validateProduct(product) {
  if (!product || !Number.isSafeInteger(product.product_id) || product.product_id < 1) {
    throw new TypeError("product_id must be a positive integer");
  }

  if (
    product.available_qty !== null &&
    (!Number.isSafeInteger(product.available_qty) || product.available_qty < 0)
  ) {
    throw new TypeError("available_qty must be a non-negative integer or null");
  }
}

export class LowStockPriorityQueue {
  constructor(threshold) {
    validateThreshold(threshold);
    this.threshold = threshold;
    this.heap = [];
    this.indices = new Map();
  }

  get size() {
    return this.heap.length;
  }

  insert(product) {
    validateProduct(product);

    const existingIndex = this.indices.get(product.product_id);
    if (product.available_qty === null || product.available_qty > this.threshold) {
      if (existingIndex !== undefined) {
        this.removeAt(existingIndex);
      }
      return false;
    }

    if (existingIndex !== undefined) {
      this.heap[existingIndex] = { ...product };
      this.rebalance(existingIndex);
      return true;
    }

    const index = this.heap.length;
    this.heap.push({ ...product });
    this.indices.set(product.product_id, index);
    this.siftUp(index);
    return true;
  }

  update(productId, availableQty) {
    if (!Number.isSafeInteger(productId) || productId < 1) {
      throw new TypeError("product_id must be a positive integer");
    }

    if (!Number.isSafeInteger(availableQty) || availableQty < 0) {
      throw new TypeError("available_qty must be a non-negative integer");
    }

    const index = this.indices.get(productId);
    if (index === undefined) {
      return false;
    }

    if (availableQty > this.threshold) {
      this.removeAt(index);
      return true;
    }

    this.heap[index] = {
      ...this.heap[index],
      available_qty: availableQty,
    };
    this.rebalance(index);
    return true;
  }

  pop() {
    if (this.heap.length === 0) {
      return null;
    }

    const product = this.heap[0];
    this.removeAt(0);
    return { ...product };
  }

  compare(left, right) {
    return left.available_qty - right.available_qty || left.product_id - right.product_id;
  }

  rebalance(index) {
    const parentIndex = Math.floor((index - 1) / 2);
    if (index > 0 && this.compare(this.heap[index], this.heap[parentIndex]) < 0) {
      this.siftUp(index);
    } else {
      this.siftDown(index);
    }
  }

  removeAt(index) {
    const removed = this.heap[index];
    const last = this.heap.pop();
    this.indices.delete(removed.product_id);

    if (index < this.heap.length) {
      this.heap[index] = last;
      this.indices.set(last.product_id, index);
      this.rebalance(index);
    }
  }

  siftUp(startIndex) {
    let index = startIndex;
    while (index > 0) {
      const parentIndex = Math.floor((index - 1) / 2);
      if (this.compare(this.heap[index], this.heap[parentIndex]) >= 0) {
        break;
      }

      this.swap(index, parentIndex);
      index = parentIndex;
    }
  }

  siftDown(startIndex) {
    let index = startIndex;

    while (true) {
      const leftIndex = index * 2 + 1;
      const rightIndex = leftIndex + 1;
      let smallestIndex = index;

      if (
        leftIndex < this.heap.length &&
        this.compare(this.heap[leftIndex], this.heap[smallestIndex]) < 0
      ) {
        smallestIndex = leftIndex;
      }

      if (
        rightIndex < this.heap.length &&
        this.compare(this.heap[rightIndex], this.heap[smallestIndex]) < 0
      ) {
        smallestIndex = rightIndex;
      }

      if (smallestIndex === index) {
        break;
      }

      this.swap(index, smallestIndex);
      index = smallestIndex;
    }
  }

  swap(leftIndex, rightIndex) {
    [this.heap[leftIndex], this.heap[rightIndex]] = [
      this.heap[rightIndex],
      this.heap[leftIndex],
    ];
    this.indices.set(this.heap[leftIndex].product_id, leftIndex);
    this.indices.set(this.heap[rightIndex].product_id, rightIndex);
  }
}

export function createLowStockPriorityQueue(products, threshold) {
  if (!Array.isArray(products)) {
    throw new TypeError("products must be an array");
  }

  const queue = new LowStockPriorityQueue(threshold);
  for (const product of products) {
    queue.insert(product);
  }

  return queue;
}
