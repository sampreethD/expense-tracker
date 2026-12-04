/* Public client configuration.
   fn       - the Supabase Edge Function that stores transactions. It validates the
              caller's Google token itself and holds the database key server-side,
              so no database credential ships to the browser.
   clientId - optional; the page stores it in localStorage after the first paste. */
window.EXPENSE_CONFIG = {
  fn: "https://pyzujvowasfujywidlqm.supabase.co/functions/v1/tx",
  clientId: ""
};
