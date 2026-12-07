import Nav from "@/components/Nav";
import Hero from "@/components/Hero";
import Story from "@/components/Story";
import How from "@/components/How";
import Markets from "@/components/Markets";
import Demo from "@/components/Demo";
import YieldSection from "@/components/YieldSection";
import MathSection from "@/components/MathSection";
import { Faq, Footer } from "@/components/Closing";
import SmoothScroll from "@/components/SmoothScroll";

export default function Home() {
  return (
    <SmoothScroll>
      <Nav />
      <main>
        <Hero />
        <Story />
        <How />
        <Markets />
        <Demo />
        <YieldSection />
        <MathSection />
        <Faq />
      </main>
      <Footer />
    </SmoothScroll>
  );
}
