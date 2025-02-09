import { trpc } from "./utils/trpc";

function App() {
  const response = trpc.hello.useQuery({ name: "Norbi" });

  if (!response.data) {
    return <div>No data</div>;
  }
  return <div>{response.data}</div>;
}

export default App;
