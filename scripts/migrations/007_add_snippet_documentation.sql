-- ============================================================
-- Migration 007: Add Snippet Documentation
--
-- Structured documentation associated with a snippet, stored separately
-- from the snippet source code. One documentation row per snippet.
--
-- Core sections (overview, prerequisites, usage instructions, notes) have
-- their own columns. The remaining structured sections live in `sections`
-- as JSONB. Input/output examples are JSONB payloads and are stored as text
-- content, never executed.
--
-- Validation and sanitization happen in lib/snippet-documentation.ts before
-- any write.
-- ============================================================

CREATE TABLE IF NOT EXISTS snippet_documentation (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- One documentation document per snippet. Deleting the snippet removes
    -- its documentation as well.
    snippet_id UUID NOT NULL UNIQUE REFERENCES snippets(id) ON DELETE CASCADE,

    -- Core documentation sections
    overview TEXT NOT NULL DEFAULT '',
    prerequisites TEXT NOT NULL DEFAULT '',
    setup_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
    usage_instructions TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',

    -- Structured example payloads: { language, format?, code }
    input_example JSONB,
    output_example JSONB,

    -- Additional structured sections (purpose, compatibility, runtime
    -- requirements, environment configuration, execution instructions,
    -- usage examples, limitations, best practices, troubleshooting)
    sections JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Documentation lookup by snippet (also enforced by the UNIQUE constraint)
CREATE INDEX IF NOT EXISTS idx_snippet_documentation_snippet
    ON snippet_documentation(snippet_id);

COMMENT ON TABLE snippet_documentation IS 'Structured documentation associated with a snippet, stored separately from snippet source code';
