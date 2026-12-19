--
-- PostgreSQL database dump
--

\restrict m4pkCrWXSRZpE4GJmG7eJxLMJaPcsF1MabYQwe3LemXdbeSr4BvNxaSNKuenz2G

-- Dumped from database version 17.6
-- Dumped by pg_dump version 18.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_table_access_method = heap;

--
-- Name: problem_statements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.problem_statements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    domain text NOT NULL,
    title text NOT NULL,
    summary text NOT NULL,
    gap text,
    existing_solutions text,
    affected_users text,
    scope_estimate text,
    itch_score numeric,
    confidence text,
    source_post_ids uuid[],
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: raw_posts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.raw_posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source text NOT NULL,
    domain text NOT NULL,
    title text NOT NULL,
    body text,
    url text,
    points integer DEFAULT 0,
    num_comments integer DEFAULT 0,
    created_at_source timestamp with time zone,
    scraped_at timestamp with time zone DEFAULT now(),
    raw_id text
);


--
-- Name: problem_statements problem_statements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.problem_statements
    ADD CONSTRAINT problem_statements_pkey PRIMARY KEY (id);


--
-- Name: raw_posts raw_posts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.raw_posts
    ADD CONSTRAINT raw_posts_pkey PRIMARY KEY (id);


--
-- Name: raw_posts raw_posts_raw_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.raw_posts
    ADD CONSTRAINT raw_posts_raw_id_key UNIQUE (raw_id);


--
-- Name: problem_statements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.problem_statements ENABLE ROW LEVEL SECURITY;

--
-- Name: problem_statements public_read_problem_statements; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_problem_statements ON public.problem_statements FOR SELECT TO authenticated, anon USING (true);


--
-- Name: raw_posts public_read_raw_posts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_raw_posts ON public.raw_posts FOR SELECT TO authenticated, anon USING (true);


--
-- Name: raw_posts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.raw_posts ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE problem_statements; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,MAINTAIN ON TABLE public.problem_statements TO anon;
GRANT SELECT,MAINTAIN ON TABLE public.problem_statements TO authenticated;
GRANT ALL ON TABLE public.problem_statements TO service_role;


--
-- Name: TABLE raw_posts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,MAINTAIN ON TABLE public.raw_posts TO anon;
GRANT SELECT,MAINTAIN ON TABLE public.raw_posts TO authenticated;
GRANT ALL ON TABLE public.raw_posts TO service_role;


--
-- PostgreSQL database dump complete
--

\unrestrict m4pkCrWXSRZpE4GJmG7eJxLMJaPcsF1MabYQwe3LemXdbeSr4BvNxaSNKuenz2G

