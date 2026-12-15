ALTER TABLE "users"
    ALTER COLUMN "password_hash" DROP NOT NULL,
    ADD COLUMN "casdoor_issuer" TEXT,
    ADD COLUMN "casdoor_subject" TEXT,
    ADD CONSTRAINT "users_casdoor_identity_complete" CHECK (
        ("casdoor_issuer" IS NULL) = ("casdoor_subject" IS NULL)
    );

CREATE UNIQUE INDEX "users_casdoor_issuer_casdoor_subject_key"
    ON "users"("casdoor_issuer", "casdoor_subject");
