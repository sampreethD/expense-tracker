/* Public client configuration for the expense tracker.
   The anon key is Supabase's *public* client key: it names the project, it ships in
   every browser by design, and on its own it can read nothing — row-level security
   in the database is what limits access to the signed-in user's own rows. */
window.EXPENSE_CONFIG = {
  url: "https://pyzujvowasfujywidlqm.supabase.co",
  key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB5enVqdm93YXNmdWp5d2lkbHFtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ0MTA2NTEsImV4cCI6MjA5OTk4NjY1MX0.Tlfxc3spxd-GaOgKiSnXBfLtYVemQ902PpfvJJAKlBo"
};
