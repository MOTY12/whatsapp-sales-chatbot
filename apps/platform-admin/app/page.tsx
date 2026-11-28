import Link from 'next/link';

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const message =
    error === 'not_provisioned'
      ? 'This Google identity has not been provisioned for platform access.'
      : error === 'sign_in'
        ? 'Sign-in could not be completed. Try again or contact an administrator.'
        : null;
  return (
    <main className="signin-shell">
      <section className="signin-card" aria-labelledby="title">
        <div className="brand-mark" aria-hidden="true">
          K
        </div>
        <p className="eyebrow">INTERNAL CONSOLE</p>
        <h1 id="title">Platform administration</h1>
        <p className="muted">
          Sign in with your provisioned Google identity to review platform
          operations.
        </p>
        {message && (
          <p className="notice notice-error" role="alert">
            {message}
          </p>
        )}
        <Link className="button button-primary button-wide" href="/auth/login">
          Continue with Google
        </Link>
        <p className="fine-print">
          Access is restricted to explicitly provisioned operators.
        </p>
      </section>
    </main>
  );
}
