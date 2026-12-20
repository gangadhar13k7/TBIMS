-- P1 User Role Alignment & Case-Insensitive Username Uniqueness
-- Aligns public.users.role with auth-service roles without failing on populated databases

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.users
        WHERE BTRIM(username) = ''
    ) THEN
        RAISE EXCEPTION
            'Cannot align user roles: blank usernames prevent safe identity mapping';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.users
        GROUP BY LOWER(BTRIM(username))
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Cannot align user roles: case-insensitive or trimmed duplicate usernames exist';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.users
        WHERE role NOT IN (
            'ADMIN',
            'MANAGER',
            'STAFF',
            'owner',
            'admin',
            'inventoryManager',
            'staff',
            'customer'
        )
    ) THEN
        RAISE EXCEPTION
            'Cannot align user roles: unsupported role values exist';
    END IF;
END;
$$;

ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS check_user_role;

UPDATE public.users
SET role = CASE role
    WHEN 'ADMIN' THEN 'admin'
    WHEN 'MANAGER' THEN 'inventoryManager'
    WHEN 'STAFF' THEN 'staff'
    ELSE role
END
WHERE role IN ('ADMIN', 'MANAGER', 'STAFF');

ALTER TABLE public.users
    ADD CONSTRAINT check_user_role
    CHECK (role IN (
        'owner',
        'admin',
        'inventoryManager',
        'staff',
        'customer'
    ));

CREATE UNIQUE INDEX IF NOT EXISTS users_username_ci_key
    ON public.users (LOWER(BTRIM(username)));
