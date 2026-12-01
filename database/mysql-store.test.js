const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeState } = require('./mysql-store');

function state(overrides = {}) {
  return {
    meta: { schemaVersion: '2.0.0-clean', lastOrderSeq: 100, updatedAt: '2026-01-01T00:00:00.000Z' },
    users: [],
    customers: [],
    employees: [],
    orders: [],
    order_items: [],
    notifications: [],
    audit_logs: [],
    ...overrides
  };
}

test('stale saves preserve customers, employees, orders and their related records', () => {
  const current = state({
    users: [{ id: 'user-customer', updatedAt: '2026-01-01T00:00:00.000Z' }],
    customers: [{ id: 'customer-1', userId: 'user-customer', createdAt: '2026-01-01T00:00:00.000Z' }],
    employees: [{ id: 'employee-1', createdAt: '2026-01-01T00:00:00.000Z' }],
    orders: [{ id: 'order-1', status: 'Confirmed', updatedAt: '2026-01-01T00:02:00.000Z' }],
    order_items: [{ id: 'item-1', orderId: 'order-1' }],
    notifications: [{ id: 'notification-1', orderId: 'order-1', isRead: true }]
  });
  const stale = state({
    meta: { schemaVersion: '2.0.0-clean', lastOrderSeq: 101, updatedAt: '2026-01-01T00:01:00.000Z' },
    users: [{ id: 'user-customer-2', updatedAt: '2026-01-01T00:01:00.000Z' }],
    customers: [{ id: 'customer-2', userId: 'user-customer-2', createdAt: '2026-01-01T00:01:00.000Z' }],
    employees: [{ id: 'employee-2', createdAt: '2026-01-01T00:01:00.000Z' }],
    orders: [
      { id: 'order-1', status: 'New', updatedAt: '2026-01-01T00:01:00.000Z' },
      { id: 'order-2', status: 'New', updatedAt: '2026-01-01T00:01:00.000Z' }
    ],
    order_items: [{ id: 'item-2', orderId: 'order-2' }],
    notifications: [
      { id: 'notification-1', orderId: 'order-1', isRead: false },
      { id: 'notification-2', orderId: 'order-2', isRead: false }
    ]
  });

  const merged = mergeState(current, stale);

  assert.deepEqual(merged.customers.map((row) => row.id), ['customer-1', 'customer-2']);
  assert.deepEqual(merged.employees.map((row) => row.id), ['employee-1', 'employee-2']);
  assert.deepEqual(merged.users.map((row) => row.id), ['user-customer', 'user-customer-2']);
  assert.equal(merged.orders[0].status, 'Confirmed');
  assert.deepEqual(merged.orders.map((row) => row.id), ['order-1', 'order-2']);
  assert.deepEqual(merged.order_items.map((row) => row.id), ['item-1', 'item-2']);
  assert.deepEqual(merged.notifications.map((row) => row.id), ['notification-1', 'notification-2']);
  assert.equal(merged.notifications[0].isRead, true);
  assert.equal(merged.meta.lastOrderSeq, 101);
});

test('only audited manual deletions remove accounts and stale saves cannot restore them', () => {
  const current = state({
    users: [
      { id: 'customer-user', updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'employee-user', updatedAt: '2026-01-01T00:00:00.000Z' }
    ],
    customers: [{ id: 'customer-1', userId: 'customer-user' }],
    employees: [{ id: 'employee-1', userId: 'employee-user' }]
  });
  const stale = state({
    users: [{ id: 'employee-user', updatedAt: '2026-01-01T00:00:00.000Z' }],
    employees: [{ id: 'employee-1', userId: 'employee-user' }],
    audit_logs: [{
      id: 'delete-customer-1',
      actionType: 'DELETE_CUSTOMER',
      entityType: 'CUSTOMER',
      entityId: 'customer-1',
      newValue: 'DELETED',
      createdAt: '2026-01-01T00:01:00.000Z'
    }]
  });

  const afterDelete = mergeState(current, stale);
  assert.deepEqual(afterDelete.customers, []);
  assert.deepEqual(afterDelete.users.map((row) => row.id), ['employee-user']);
  assert.deepEqual(afterDelete.employees.map((row) => row.id), ['employee-1']);

  const staleBeforeDelete = state({
    users: current.users,
    customers: current.customers,
    employees: current.employees
  });
  const afterStaleSave = mergeState(afterDelete, staleBeforeDelete);
  assert.deepEqual(afterStaleSave.customers, []);
  assert.deepEqual(afterStaleSave.users.map((row) => row.id), ['employee-user']);
});

test('concurrent order submissions keep unique order numbers', () => {
  const current = state({
    meta: { schemaVersion: '2.0.0-clean', lastOrderSeq: 101, updatedAt: '2026-01-01T00:01:00.000Z' },
    orders: [{ id: 'order-1', orderNumber: 'CW-000101', updatedAt: '2026-01-01T00:01:00.000Z' }]
  });
  const incoming = state({
    meta: { schemaVersion: '2.0.0-clean', lastOrderSeq: 101, updatedAt: '2026-01-01T00:02:00.000Z' },
    orders: [{ id: 'order-2', orderNumber: 'CW-000101', updatedAt: '2026-01-01T00:02:00.000Z' }],
    notifications: [{
      id: 'notification-2',
      orderId: 'order-2',
      orderNumber: 'CW-000101',
      title: 'New Order Received — CW-000101',
      message: 'Order ID: CW-000101',
      isRead: false
    }]
  });

  const merged = mergeState(current, incoming);
  const newOrder = merged.orders.find((row) => row.id === 'order-2');

  assert.equal(merged.orders.length, 2);
  assert.equal(newOrder.orderNumber, 'CW-000102');
  assert.equal(merged.notifications[0].orderNumber, 'CW-000102');
  assert.equal(merged.meta.lastOrderSeq, 102);
});
