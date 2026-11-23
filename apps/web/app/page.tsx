import { Button } from "@system-dna/ui";
import Link from "next/link";
import { Wordmark } from "./wordmark";

export default function Home() {
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-4 py-12">
      <Wordmark />
      <h1 className="text-page text-text-1">Evidence-backed dependency and impact analysis for TypeScript repositories.</h1>
      <p className="max-w-prose text-body text-text-2">
        This build contains the design system and the application shell. Repository analysis and the graph are not built yet, so no
        repository can be analyzed. The sample data in the workbench is a hand-written fixture and is labeled as such.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="primary">
          <Link href="/projects">Open the workbench</Link>
        </Button>
        <Button asChild>
          <Link href="/sample/overview">Look at the sample data</Link>
        </Button>
        <Button asChild>
          <Link href="/design">Design system reference</Link>
        </Button>
      </div>
    </main>
  );
}
