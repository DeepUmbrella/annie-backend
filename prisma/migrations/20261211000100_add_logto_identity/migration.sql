ALTER TABLE "users"
    ALTER COLUMN "password_hash" DROP NOT NULL,
    ADD COLUMN "logto_issuer" TEXT,
    ADD COLUMN "logto_subject" TEXT,
    ADD CONSTRAINT "users_logto_identity_complete" CHECK (
        ("logto_issuer" IS NULL) = ("logto_subject" IS NULL)
    );

CREATE UNIQUE INDEX "users_logto_issuer_logto_subject_key"
    ON "users"("logto_issuer", "logto_subject");
