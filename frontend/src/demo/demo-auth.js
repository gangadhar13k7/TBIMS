export const DEMO_CREDENTIALS = [
  { username: 'owner', password: 'Owner@123', role: 'owner' },
  { username: 'admin', password: 'Admin@123', role: 'admin' },
  { username: 'manager', password: 'Manager@123', role: 'inventoryManager' },
  { username: 'staff', password: 'Staff@123', role: 'staff' },
  { username: 'customer', password: 'Customer@123', role: 'customer' },
]

export function authenticateDemoUser({ username, password }) {
  const normalized = String(username || '').trim().toLowerCase()
  const match = DEMO_CREDENTIALS.find(
    (entry) => entry.username === normalized && entry.password === password,
  )
  if (!match) {
    return null
  }
  return {
    token: `demo-session-${match.role}`,
    user: {
      username: match.username,
      role: match.role,
    },
  }
}
