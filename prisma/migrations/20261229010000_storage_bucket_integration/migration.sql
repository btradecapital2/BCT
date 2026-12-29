DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
        RAISE EXCEPTION 'Supabase Storage tables storage.buckets and storage.objects must exist before applying this migration.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'storage'
          AND tablename = 'objects'
          AND policyname = 'btradecapital_managed_storage_server_access'
    ) THEN
        RAISE EXCEPTION 'Storage policy btradecapital_managed_storage_server_access already exists. Inspect it before applying this migration; existing policies are not replaced.';
    END IF;

    IF EXISTS (
        SELECT expected_bucket.id
        FROM (VALUES
            ('avatars'),
            ('admin-avatars'),
            ('kyc-documents'),
            ('user-documents'),
            ('company-documents'),
            ('transaction-receipts'),
            ('platform-assets'),
            ('contracts')
        ) AS expected_bucket(id)
        LEFT JOIN storage.buckets bucket ON bucket.id = expected_bucket.id
        WHERE bucket.id IS NULL
    ) THEN
        RAISE EXCEPTION 'All eight existing BtradeCapital Storage buckets must be present before applying this migration. No buckets are created by this migration.';
    END IF;

    IF EXISTS (
        SELECT expected_bucket.id
        FROM (VALUES
            ('kyc-documents'),
            ('user-documents'),
            ('company-documents'),
            ('transaction-receipts'),
            ('contracts')
        ) AS expected_bucket(id)
        JOIN storage.buckets bucket ON bucket.id = expected_bucket.id
        WHERE bucket.public IS DISTINCT FROM FALSE
    ) THEN
        RAISE EXCEPTION 'KYC, user, company, transaction receipt, and contract buckets must already be private. Bucket visibility is not changed by this migration.';
    END IF;

    IF EXISTS (
        SELECT expected_bucket.id
        FROM (VALUES
            ('avatars', 5242880::bigint, ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]),
            ('admin-avatars', 5242880::bigint, ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]),
            ('kyc-documents', 15728640::bigint, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::text[]),
            ('user-documents', 15728640::bigint, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::text[]),
            ('company-documents', 15728640::bigint, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::text[]),
            ('transaction-receipts', 10485760::bigint, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::text[]),
            ('platform-assets', 10485760::bigint, ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]),
            ('contracts', 20971520::bigint, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::text[])
        ) AS expected_bucket(id, minimum_file_size, required_mime_types)
        JOIN storage.buckets bucket ON bucket.id = expected_bucket.id
        WHERE (bucket.file_size_limit IS NOT NULL AND bucket.file_size_limit < expected_bucket.minimum_file_size)
           OR (
               bucket.allowed_mime_types IS NOT NULL
               AND NOT (expected_bucket.required_mime_types <@ bucket.allowed_mime_types)
           )
    ) THEN
        RAISE EXCEPTION 'One or more existing Storage buckets have a file-size limit or allowed MIME types that do not support the application. Adjust bucket settings before applying this migration; it does not change bucket settings.';
    END IF;
END $$;

CREATE TYPE "UserStorageDocumentKind" AS ENUM ('USER', 'COMPANY', 'CONTRACT');

CREATE TABLE "UserStorageDocument" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "UserStorageDocumentKind" NOT NULL,
    "filename" VARCHAR(255) NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" VARCHAR(128) NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserStorageDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserStorageDocument_storageKey_key"
ON "UserStorageDocument"("storageKey");

CREATE INDEX "UserStorageDocument_userId_kind_createdAt_idx"
ON "UserStorageDocument"("userId", "kind", "createdAt");

ALTER TABLE "UserStorageDocument"
ADD CONSTRAINT "UserStorageDocument_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserStorageDocument" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "UserStorageDocument" FROM anon, authenticated;

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

CREATE POLICY btradecapital_managed_storage_server_access
ON storage.objects
AS RESTRICTIVE
FOR ALL
TO anon, authenticated
USING (
    bucket_id NOT IN (
        'avatars',
        'admin-avatars',
        'kyc-documents',
        'user-documents',
        'company-documents',
        'transaction-receipts',
        'platform-assets',
        'contracts'
    )
)
WITH CHECK (
    bucket_id NOT IN (
        'avatars',
        'admin-avatars',
        'kyc-documents',
        'user-documents',
        'company-documents',
        'transaction-receipts',
        'platform-assets',
        'contracts'
    )
);
