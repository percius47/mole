import { DigWatch } from "./components/DigWatch";
import { Faq } from "./components/Faq";
import { Features } from "./components/Features";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { Pricing } from "./components/Pricing";
import { Quickstart } from "./components/Quickstart";
import { SampleStudio } from "./components/SampleStudio";
import { WhyMole } from "./components/WhyMole";

export function App() {
  return (
    <>
      <Header />
      <main>
        <Hero />
        <DigWatch />
        <WhyMole />
        <Features />
        <SampleStudio />
        <Quickstart />
        <Pricing />
        <Faq />
      </main>
      <Footer />
    </>
  );
}
