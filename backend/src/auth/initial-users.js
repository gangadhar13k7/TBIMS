import { hashPassword } from "./auth-service.js";

export const initialAccounts = [
  { username: "owner", role: "owner", passwordVariable: "TBIMS_OWNER_PASSWORD" },
  { username: "admin", role: "admin", passwordVariable: "TBIMS_ADMIN_PASSWORD" },
  {
    username: "manager",
    role: "inventoryManager",
    passwordVariable: "TBIMS_MANAGER_PASSWORD",
  },
  { username: "staff", role: "staff", passwordVariable: "TBIMS_STAFF_PASSWORD" },
  {
    username: "customer",
    role: "customer",
    passwordVariable: "TBIMS_CUSTOMER_PASSWORD",
  },
];

export async function addMissingInitialAccounts(
  existingUsers,
  { getPassword, hash = hashPassword } = {},
) {
  if (!Array.isArray(existingUsers) || typeof getPassword !== "function") {
    throw new TypeError("Existing users and a password reader are required.");
  }

  const usernames = new Set();
  for (const user of existingUsers) {
    const key =
      typeof user?.username === "string"
        ? user.username.trim().toLowerCase()
        : "";
    if (!key || usernames.has(key)) {
      throw new Error("AUTH_USERS contains an invalid or duplicate username.");
    }
    usernames.add(key);
  }

  const users = [...existingUsers];
  const addedAccounts = [];

  for (const account of initialAccounts) {
    const existing = users.find(
      (user) => user.username.trim().toLowerCase() === account.username,
    );
    if (existing) {
      if (existing.role !== account.role) {
        throw new Error(
          `The existing ${account.username} account has a different role; no accounts were changed.`,
        );
      }
      continue;
    }

    const password = await getPassword(account);
    if (typeof password !== "string" || password.length < 12) {
      throw new Error(
        `Set a password of at least 12 characters for ${account.username}.`,
      );
    }

    users.push({
      username: account.username,
      passwordHash: await hash(password),
      role: account.role,
    });
    addedAccounts.push({ username: account.username, role: account.role });
  }

  return { users, addedAccounts };
}
