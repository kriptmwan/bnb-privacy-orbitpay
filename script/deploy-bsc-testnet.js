const fs=require('fs');const path=require('path');
require('dotenv').config();
const {JsonRpcProvider,Wallet,ContractFactory,formatEther}=require('ethers');
const RPCS=['https://bsc-testnet-dataseed.bnbchain.org','https://bsc-testnet-rpc.publicnode.com','https://data-seed-prebsc-1-s1.bnbchain.org:8545'];
function artifact(n){return JSON.parse(fs.readFileSync(path.join('artifacts/src',n+'.sol',n+'.json'),'utf8'))}
(async()=>{
 let provider,wallet;
 for(const u of RPCS){try{provider=new JsonRpcProvider(u);const net=await provider.getNetwork();if(Number(net.chainId)!==97)continue;wallet=new Wallet(process.env.DEPLOYER_PRIVATE_KEY,provider);console.log('rpc',u);break}catch(e){}}
 if(!wallet)throw new Error('no rpc');
 const bal=await provider.getBalance(wallet.address);
 console.log('deployer',wallet.address,'balance_tBNB',formatEther(bal));
 if(bal===0n)throw new Error('INSUFFICIENT_TBNB');
 const fee=await provider.getFeeData();console.log('gasPrice',fee.gasPrice?.toString());
 const tokenArt=artifact('MockConfidentialUSDT');
 const token=await new ContractFactory(tokenArt.abi,tokenArt.bytecode,wallet).deploy();
 console.log('token_tx',token.deploymentTransaction().hash);
 await token.waitForDeployment();const tokenAddr=await token.getAddress();console.log('token',tokenAddr);
 const payArt=artifact('ConfidentialAgentPayroll');
 // agent=vault=deployer for testnet demo; split 8800 bps (88/12, same as OrbitPay test)
 const payroll=await new ContractFactory(payArt.abi,payArt.bytecode,wallet).deploy(wallet.address,wallet.address,8800,tokenAddr);
 console.log('payroll_tx',payroll.deploymentTransaction().hash);
 await payroll.waitForDeployment();const payAddr=await payroll.getAddress();console.log('payroll',payAddr);
 const out={chainId:97,deployer:wallet.address,token:tokenAddr,tokenTx:token.deploymentTransaction().hash,payroll:payAddr,payrollTx:payroll.deploymentTransaction().hash,splitBps:8800,agent:wallet.address,vault:wallet.address,at:new Date().toISOString()};
 fs.writeFileSync('deployments/bsc-testnet.json',JSON.stringify(out,null,2));
 // verify code + views
 for(const a of [tokenAddr,payAddr]){const c=await provider.getCode(a);console.log('code',a,(c.length-2)/2,'bytes')}
 console.log('employer',await payroll.employer(),'agent',await payroll.agent(),'token_view',await payroll.token(),'split',Number(await payroll.splitBps()));
 console.log('balance_after',formatEther(await provider.getBalance(wallet.address)));
})().catch(e=>{console.error(e.shortMessage||e.message);process.exit(1)})
