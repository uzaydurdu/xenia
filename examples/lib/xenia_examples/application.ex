defmodule XeniaExamples.Application do
  # See https://elixir.hexdocs.pm/Application.html
  # for more information on OTP Applications
  @moduledoc false

  use Application

  @impl true
  def start(_type, _args) do
    # In development, a server log line for an event that changed no assigns
    # (Xenia.EventLog). dev_routes is set only in config/dev.exs.
    if Application.get_env(:xenia_examples, :dev_routes), do: Xenia.EventLog.attach()

    children = [
      XeniaExamplesWeb.Telemetry,
      {DNSCluster, query: Application.get_env(:xenia_examples, :dns_cluster_query) || :ignore},
      {Phoenix.PubSub, name: XeniaExamples.PubSub},
      # Start a worker by calling: XeniaExamples.Worker.start_link(arg)
      # {XeniaExamples.Worker, arg},
      # Start to serve requests, typically the last entry
      XeniaExamplesWeb.Endpoint
    ]

    # See https://elixir.hexdocs.pm/Supervisor.html
    # for other strategies and supported options
    opts = [strategy: :one_for_one, name: XeniaExamples.Supervisor]
    Supervisor.start_link(children, opts)
  end

  # Tell Phoenix to update the endpoint configuration
  # whenever the application is updated.
  @impl true
  def config_change(changed, _new, removed) do
    XeniaExamplesWeb.Endpoint.config_change(changed, removed)
    :ok
  end
end
