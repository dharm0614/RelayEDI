import { Link } from "react-router-dom";
import AppShell from "../components/AppShell.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import { useAuth } from "../hooks/useAuth.js";

const steps = [
  {
    n: "1",
    title: "Scan the invoice",
    body: "Photograph every page or drop in a PDF. One invoice, as many pages as you need.",
  },
  {
    n: "2",
    title: "Relay matches UPCs",
    body: "Line items, quantities, and prices are read, then each product is matched to a barcode.",
  },
  {
    n: "3",
    title: "Download the EDI file",
    body: "Download EDI, email the ABC store file, or sync to your POS. That is the whole job.",
  },
];

const faqs = [
  {
    q: "How much does it cost?",
    a: "$100 per store per month. Cancel anytime. Each location is billed on its own.",
  },
  {
    q: "Do I need a scanner?",
    a: "No. Use your phone camera, the in-browser camera, or upload a PDF from the computer.",
  },
  {
    q: "What file do I get?",
    a: "An EDI file your POS can take, plus CSV. You can download it or email it from the invoice.",
  },
];

function Cta({ user, onDark = false }) {
  if (user) {
    return (
      <Button to="/app" className={`sm:w-auto ${onDark ? "btn-on-dark" : ""}`}>
        Open dashboard
      </Button>
    );
  }
  return (
    <div className="flex w-full flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
      <Button to="/register" className={`sm:w-auto ${onDark ? "btn-on-dark" : ""}`}>
        Start with your first store
      </Button>
      <Button to="/login" className={`sm:w-auto ${onDark ? "btn-on-dark" : ""}`} variant={onDark ? "primary" : "secondary"}>
        Sign in
      </Button>
    </div>
  );
}

export default function Landing() {
  const { user } = useAuth();

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl px-4 py-16 sm:py-24">
        <section className="rounded-[8px] bg-black px-6 py-16 text-center text-white sm:px-12 sm:py-20">
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-neutral-400">RelayEDI</p>
          <h1 className="mt-4 text-[30px] font-semibold tracking-tight sm:text-[32px]">
            Scan an invoice. Get an EDI file. Done.
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-[15px] text-neutral-300">
            Built for convenience stores. Photograph a paper invoice, match every line to a UPC, and send a file your POS can take.
          </p>
          <div className="mt-8 flex justify-center">
            <Cta user={user} onDark />
          </div>
          <p className="mt-4 text-sm text-neutral-400">$100 per store / month. Plain pricing. Cancel anytime.</p>
        </section>

        <section className="mt-16">
          <h2 className="section-title text-center">How it works</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            {steps.map((step) => (
              <Card key={step.n}>
                <p className="caption font-semibold">{step.n}</p>
                <h3 className="mt-2 text-[18px] font-semibold">{step.title}</h3>
                <p className="body-text mt-2">{step.body}</p>
              </Card>
            ))}
          </div>
        </section>

        <section className="mt-16 grid items-center gap-8 lg:grid-cols-2">
          <div>
            <h2 className="section-title">Phone scan to EDI</h2>
            <p className="body-text mt-2">
              Capture pages on the phone or upload a PDF on the computer. Relay reads the invoice, matches barcodes, and hands you the file.
            </p>
            <div className="mt-6">
              <Cta user={user} />
            </div>
          </div>
          <div className="scan-demo" aria-hidden="true">
            <div className="scan-demo-frame">
              <div className="scan-demo-line w-2/3" />
              <div className="scan-demo-line w-full" />
              <div className="scan-demo-line w-5/6" />
              <div className="scan-demo-line w-3/4" />
              <div className="scan-demo-line w-1/2" />
            </div>
            <div className="scan-demo-scan" />
            <div className="scan-demo-file">invoice.abc</div>
          </div>
        </section>

        <section className="mt-16">
          <Card className="px-6 py-8 text-center">
            <h2 className="section-title">Pricing</h2>
            <p className="mt-3 text-[30px] font-semibold tabular-nums">$100</p>
            <p className="body-text mt-1">per store / month</p>
            <p className="caption mx-auto mt-3 max-w-md">
              One subscription per location. Uploads stay locked until that store is active.
            </p>
            <div className="mt-6 flex justify-center">
              <Cta user={user} />
            </div>
          </Card>
        </section>

        <section className="mt-16">
          <h2 className="section-title">FAQ</h2>
          <div className="mt-4 space-y-3">
            {faqs.map((item) => (
              <Card key={item.q} as="article">
                <h3 className="font-semibold">{item.q}</h3>
                <p className="body-text mt-1">{item.a}</p>
              </Card>
            ))}
          </div>
        </section>

        <section className="mt-16 text-center">
          <h2 className="section-title">Ready when you are</h2>
          <p className="body-text mt-2">Start with your first store. You can add more locations later.</p>
          <div className="mt-6 flex justify-center">
            <Cta user={user} />
          </div>
          {user ? null : (
            <p className="caption mt-4">
              Already have an account?{" "}
              <Link to="/login" className="font-semibold text-ink underline">
                Sign in
              </Link>
            </p>
          )}
        </section>
      </main>
    </AppShell>
  );
}
