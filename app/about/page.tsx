import InfoPage from '@/components/InfoPage';

export default function About(){
  return <InfoPage eyebrow="About the platform" title="A considered space to explore markets" lead="BtradeCapital brings Demo practice trading and Real financial account workflows together while keeping account records separate." updated="October 27, 2026" sections={[
    {title:'Platform overview',content:<p>Market, wallet, and account tools share one workspace. Demo supports practice trading; Real is a financial account for balances, deposits, withdrawals, and financial history only.</p>},
    {title:'Designed for clarity',content:<p>Portfolio and activity reflect the selected account. Market sources are labeled; internal balances remain separate from provider-reported market data.</p>},
    {title:'Execution environment',content:<p>Trading is available only in Demo mode, where practice activity is simulated and has no cash value. Real accounts support financial services and do not provide trading. BtradeCapital is not a bank, custodian, live exchange, or investment adviser and does not provide personalized advice.</p>},
  ]}/>;
}
