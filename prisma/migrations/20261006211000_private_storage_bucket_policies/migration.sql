DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM (VALUES
            ('avatars', 5242880::BIGINT, ARRAY['image/jpeg', 'image/png', 'image/webp']::TEXT[]),
            ('kyc-documents', 15728640::BIGINT, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::TEXT[]),
            ('transaction-receipts', 10485760::BIGINT, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::TEXT[]),
            ('user-documents', 15728640::BIGINT, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::TEXT[])
        ) AS expected(id, minimum_file_size, required_mime_types)
        LEFT JOIN storage.buckets bucket ON bucket.id = expected.id
        WHERE bucket.id IS NULL
           OR (bucket.file_size_limit IS NOT NULL AND bucket.file_size_limit < expected.minimum_file_size)
           OR (
               bucket.allowed_mime_types IS NOT NULL
               AND NOT (expected.required_mime_types <@ bucket.allowed_mime_types)
           )
    ) THEN
        RAISE EXCEPTION 'The current BtradeCapital Storage buckets and upload restrictions are required before applying policies.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM (VALUES ('kyc-documents'), ('transaction-receipts'), ('user-documents')) AS expected(id)
        JOIN storage.buckets bucket ON bucket.id = expected.id
        WHERE bucket.public IS DISTINCT FROM FALSE
    ) THEN
        RAISE EXCEPTION 'KYC, transaction receipt, and user document buckets must already be private. Bucket visibility is not changed by this migration.';
    END IF;
END $$;

CREATE POLICY aurevia_kyc_documents_block_client_access
ON storage.objects
AS RESTRICTIVE
FOR ALL
TO anon, authenticated
USING (bucket_id <> 'kyc-documents')
WITH CHECK (bucket_id <> 'kyc-documents');

CREATE POLICY btradecapital_avatars_block_client_access
ON storage.objects
AS RESTRICTIVE
FOR ALL
TO anon, authenticated
USING (bucket_id <> 'avatars')
WITH CHECK (bucket_id <> 'avatars');

CREATE POLICY btradecapital_transaction_receipts_block_client_access
ON storage.objects
AS RESTRICTIVE
FOR ALL
TO anon, authenticated
USING (bucket_id <> 'transaction-receipts')
WITH CHECK (bucket_id <> 'transaction-receipts');

CREATE POLICY btradecapital_user_documents_block_client_access
ON storage.objects
AS RESTRICTIVE
FOR ALL
TO anon, authenticated
USING (bucket_id <> 'user-documents')
WITH CHECK (bucket_id <> 'user-documents');
